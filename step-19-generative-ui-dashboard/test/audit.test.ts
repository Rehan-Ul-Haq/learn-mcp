// Step 16, instruction 6 (SECURITY.md R8 and R11): every call leaves one
// audit row, with no names, emails, argument values or secrets in it; admins
// read it with list_audit_log, within their own company only; the Worker can
// add rows but never change or delete them; and the new per-user limits on
// reads, searches and the Events and Tasks methods hold.

import type { Client } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { DatabaseError } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { argumentsDigest } from "../src/security/confirm";
import { READ_LIMIT, SEARCH_LIMIT, WRITE_LIMIT } from "../src/state/user-state";
import { userState } from "../src/state/user-state-client";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { type Connection, connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";
import { rpc } from "./helpers/tasks";
import { testWebhookSecret } from "./helpers/webhooks";

type Result = Awaited<ReturnType<Client["callTool"]>>;
const textOf = (result: Result) => (result.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");

type AuditRow = { actor: string; client_id: string | null; action: string; outcome: string; duration_ms: number; arguments_digest: string | null };

// The company's audit rows, read as the owner. Rows are written after the
// answer (waitUntil), so this waits until `count` have arrived.
async function auditRows(orgId: string, count: number): Promise<AuditRow[]> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const rows = await withOwnerDb(
      async (db) =>
        (await db.query<AuditRow>("SELECT actor, client_id, action, outcome, duration_ms, arguments_digest FROM audit_log WHERE org_id = $1 ORDER BY at", [orgId]))
          .rows,
    );
    if (rows.length >= count) return rows;
    if (Date.now() > deadline) throw new Error(`Only ${rows.length} of ${count} audit rows arrived: ${JSON.stringify(rows)}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const cleanUp = (...orgIds: string[]) =>
  withOwnerDb(async (db) => {
    for (const orgId of orgIds) await db.query("DELETE FROM audit_log WHERE org_id = $1", [orgId]);
  });

describe("the audit log", { timeout: 90_000 }, () => {
  it("records each call: who, which app, what, how it ended and a digest of the arguments, never their values", async () => {
    requireConnector();
    const admin = await connectNewUser();
    const member = await connectMemberOf(admin.orgId);
    const memberEmail = `nobody-${crypto.randomUUID()}@example.com`;
    const adminClient = await mcpClient(admin.accessToken);
    const memberClient = await mcpClient(member.accessToken);
    try {
      await adminClient.callTool({ name: "whoami", arguments: {} }); // ok
      await adminClient.callTool({ name: "remove_member", arguments: { email: memberEmail } }); // confirmation_needed
      await memberClient.callTool({ name: "invite_member", arguments: { email: memberEmail, role: "member" } }); // refused (role)

      const rows = await auditRows(admin.orgId, 3);
      expect(rows.map((r) => [r.actor, r.action, r.outcome])).toEqual([
        [admin.userId, "whoami", "ok"],
        [admin.userId, "remove_member", "confirmation_needed"],
        [member.userId, "invite_member", "refused"],
      ]);
      expect(rows[1].arguments_digest).toBe(await argumentsDigest({ email: memberEmail }));
      for (const row of rows) {
        expect(row.client_id).toBeTruthy();
        expect(row.duration_ms).toBeGreaterThanOrEqual(0);
      }
      // No email, no argument value anywhere in the stored rows.
      expect(JSON.stringify(rows)).not.toContain(memberEmail);
      expect(JSON.stringify(rows)).not.toContain("@");
    } finally {
      await Promise.all([adminClient.close(), memberClient.close()]);
      await cleanUp(admin.orgId);
    }
  });

  it("records the Events methods too: a member's refused webhook subscription", async () => {
    requireConnector();
    const admin = await connectNewUser();
    const member = await connectMemberOf(admin.orgId);
    try {
      const answer = await rpc(member.accessToken, "events/subscribe", {
        name: "order.created",
        arguments: {},
        delivery: { mode: "webhook", url: "https://hooks.example.com/x", secret: testWebhookSecret() },
      });
      expect(answer.error?.message).toContain("Only a company admin");
      const [row] = await auditRows(admin.orgId, 1);
      expect(row).toMatchObject({ actor: member.userId, action: "events/subscribe", outcome: "refused" });
      // The webhook secret is in the arguments; only their digest is kept.
      expect(row.arguments_digest).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await cleanUp(admin.orgId);
    }
  });

  it("lets an admin read it with list_audit_log, refuses a member, and shows another company nothing", async () => {
    requireConnector();
    const admin = await connectNewUser();
    const member = await connectMemberOf(admin.orgId);
    const outsider = await connectNewUser(); // an admin of another company
    const adminClient = await mcpClient(admin.accessToken);
    const memberClient = await mcpClient(member.accessToken);
    const outsiderClient = await mcpClient(outsider.accessToken);
    try {
      await adminClient.callTool({ name: "whoami", arguments: {} });
      await auditRows(admin.orgId, 1);

      const listed = await adminClient.callTool({ name: "list_audit_log", arguments: {} });
      expect(listed.isError, textOf(listed)).toBeFalsy();
      const entries = (listed.structuredContent as { entries: { actor: string; action: string; actor_name: string | null }[] }).entries;
      expect(entries.some((e) => e.actor === admin.userId && e.action === "whoami")).toBe(true);
      expect(entries.find((e) => e.action === "whoami")?.actor_name).toBe("Test User"); // looked up when shown, not stored

      const refused = await memberClient.callTool({ name: "list_audit_log", arguments: {} });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain("only company admins can read the audit log");

      const theirs = await outsiderClient.callTool({ name: "list_audit_log", arguments: {} });
      const seen = (theirs.structuredContent as { entries: { actor: string }[] }).entries;
      expect(seen.some((e) => e.actor === admin.userId)).toBe(false);
    } finally {
      await Promise.all([adminClient.close(), memberClient.close(), outsiderClient.close()]);
      await cleanUp(admin.orgId, outsider.orgId);
    }
  });

  it("can't be changed or deleted by the Worker's database role, only added to", async () => {
    requireConnector();
    const admin = await connectNewUser();
    const ctx = { orgId: admin.orgId, database: "HYPERDRIVE" };
    const codeOf = (work: Promise<unknown>) => work.then(() => "allowed", (e) => (e instanceof DatabaseError ? e.code : String(e)));
    try {
      await forTenant(
        ctx,
        (db) => db.query("INSERT INTO audit_log (org_id, actor, action, outcome) VALUES ($1, $2, 'whoami', 'ok')", [admin.orgId, admin.userId]),
        { write: true },
      );
      expect(await codeOf(forTenant(ctx, (db) => db.query("UPDATE audit_log SET outcome = 'error' WHERE org_id = $1", [admin.orgId]), { write: true }))).toBe("42501");
      expect(await codeOf(forTenant(ctx, (db) => db.query("DELETE FROM audit_log WHERE org_id = $1", [admin.orgId]), { write: true }))).toBe("42501");
    } finally {
      await cleanUp(admin.orgId);
    }
  });
});

describe("per-user rate limits on reads, searches and the methods", { timeout: 60_000 }, () => {
  // Uses up a user's tokens straight in their Durable Object, which is what
  // many quick calls would do, without making them all.
  async function exhaust(user: Connection, kind: "read" | "search" | "write") {
    const state = userState({ orgId: user.orgId, userId: user.userId });
    const limit = kind === "read" ? READ_LIMIT : kind === "search" ? SEARCH_LIMIT : WRITE_LIMIT;
    for (let i = 0; i < limit; i++) {
      const token = kind === "write" ? await state.takeWriteToken() : await state.takeToken(kind);
      expect(token.ok).toBe(true);
    }
  }

  it(`refuses a read tool after ${READ_LIMIT} reads a minute, for that user only`, async () => {
    const user = await connectNewUser();
    const other = await connectMemberOf(user.orgId);
    await exhaust(user, "read");
    const client = await mcpClient(user.accessToken);
    const otherClient = await mcpClient(other.accessToken);
    try {
      const refused = await client.callTool({ name: "whoami", arguments: {} });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toMatch(/Rate limit reached: at most 120 reads per user every 60 seconds\. Nothing was read\. Try again in \d+ second/);
      expect(refused._meta?.["com.stockroom/outcome"]).toBe("rate_limited");
      // A colleague in the same company is unaffected.
      expect((await otherClient.callTool({ name: "whoami", arguments: {} })).isError).toBeFalsy();
    } finally {
      await Promise.all([client.close(), otherClient.close()]);
      await cleanUp(user.orgId);
    }
  });

  it(`refuses a search by meaning after ${SEARCH_LIMIT} a minute, before Workers AI is called`, async () => {
    const user = await connectNewUser();
    await exhaust(user, "search");
    const client = await mcpClient(user.accessToken);
    try {
      const refused = await client.callTool({ name: "search_sales_policy", arguments: { question: "What is the returns policy?" } });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain("at most 20 searches by meaning per user");
      // Reads are counted separately: other read tools still work.
      expect((await client.callTool({ name: "whoami", arguments: {} })).isError).toBeFalsy();
    } finally {
      await client.close();
      await cleanUp(user.orgId);
    }
  });

  it("limits the Events and Tasks methods: a subscription after the write limit is refused, and nothing is stored", async () => {
    const admin = await connectNewUser();
    await exhaust(admin, "write");
    try {
      const answer = await rpc(admin.accessToken, "events/subscribe", {
        name: "order.created",
        arguments: {},
        delivery: { mode: "webhook", url: "https://hooks.example.com/x", secret: testWebhookSecret() },
      });
      expect(answer.error?.message).toMatch(/Rate limit reached: at most 20 changes per user/);
      const task = await rpc(admin.accessToken, "tasks/cancel", { taskId: crypto.randomUUID() });
      expect(task.error?.message).toMatch(/Rate limit reached/);
      expect(await userState({ orgId: admin.orgId, userId: admin.userId }).webhooksFor("order.created")).toEqual([]);
    } finally {
      await cleanUp(admin.orgId);
    }
  });
});
