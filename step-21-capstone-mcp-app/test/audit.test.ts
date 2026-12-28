// Every tool call leaves one audit row, with no names, emails, argument values
// or secrets in it; managers read it with list_audit_log, within their own
// company only; and the Worker can add rows but never change or delete them.

import type { Client } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { DatabaseError } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { argumentsDigest } from "../src/security/confirm";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";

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
    const manager = await connectNewUser();
    const staff = await connectMemberOf(manager.orgId);
    const strangerEmail = `nobody-${crypto.randomUUID()}@example.com`;
    const managerClient = await mcpClient(manager.accessToken);
    const staffClient = await mcpClient(staff.accessToken);
    try {
      await managerClient.callTool({ name: "whoami", arguments: {} }); // ok
      await managerClient.callTool({ name: "remove_member", arguments: { email: strangerEmail } }); // confirmation_needed
      await staffClient.callTool({ name: "invite_member", arguments: { email: strangerEmail, role: "staff" } }); // refused (role)

      const rows = await auditRows(manager.orgId, 3);
      expect(rows.map((r) => [r.actor, r.action, r.outcome])).toEqual([
        [manager.userId, "whoami", "ok"],
        [manager.userId, "remove_member", "confirmation_needed"],
        [staff.userId, "invite_member", "refused"],
      ]);
      expect(rows[1].arguments_digest).toBe(await argumentsDigest({ email: strangerEmail }));
      for (const row of rows) {
        expect(row.client_id).toBeTruthy();
        expect(row.duration_ms).toBeGreaterThanOrEqual(0);
      }
      // No email, no argument value anywhere in the stored rows.
      expect(JSON.stringify(rows)).not.toContain(strangerEmail);
      expect(JSON.stringify(rows)).not.toContain("@");
    } finally {
      await Promise.all([managerClient.close(), staffClient.close()]);
      await cleanUp(manager.orgId);
    }
  });

  it("lets a manager read it with list_audit_log, refuses staff, and shows another company nothing", async () => {
    requireConnector();
    const manager = await connectNewUser();
    const staff = await connectMemberOf(manager.orgId);
    const outsider = await connectNewUser(); // a manager of another company
    const managerClient = await mcpClient(manager.accessToken);
    const staffClient = await mcpClient(staff.accessToken);
    const outsiderClient = await mcpClient(outsider.accessToken);
    try {
      await managerClient.callTool({ name: "whoami", arguments: {} });
      await auditRows(manager.orgId, 1);

      const listed = await managerClient.callTool({ name: "list_audit_log", arguments: {} });
      expect(listed.isError, textOf(listed)).toBeFalsy();
      const entries = (listed.structuredContent as { entries: { actor: string; action: string; actor_name: string | null }[] }).entries;
      expect(entries.some((e) => e.actor === manager.userId && e.action === "whoami")).toBe(true);
      expect(entries.find((e) => e.action === "whoami")?.actor_name).toBe("Test User"); // looked up when shown, not stored

      const refused = await staffClient.callTool({ name: "list_audit_log", arguments: {} });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain("only managers can read the audit log");

      const theirs = await outsiderClient.callTool({ name: "list_audit_log", arguments: {} });
      const seen = (theirs.structuredContent as { entries: { actor: string }[] }).entries;
      expect(seen.some((e) => e.actor === manager.userId)).toBe(false);
    } finally {
      await Promise.all([managerClient.close(), staffClient.close(), outsiderClient.close()]);
      await cleanUp(manager.orgId, outsider.orgId);
    }
  });

  it("can't be changed or deleted by the Worker's database role, only added to", async () => {
    requireConnector();
    const manager = await connectNewUser();
    const ctx = { orgId: manager.orgId };
    const codeOf = (work: Promise<unknown>) => work.then(() => "allowed", (e) => (e instanceof DatabaseError ? e.code : String(e)));
    try {
      await forTenant(
        ctx,
        (db) => db.query("INSERT INTO audit_log (org_id, actor, action, outcome) VALUES ($1, $2, 'whoami', 'ok')", [manager.orgId, manager.userId]),
        { write: true },
      );
      expect(await codeOf(forTenant(ctx, (db) => db.query("UPDATE audit_log SET outcome = 'error' WHERE org_id = $1", [manager.orgId]), { write: true }))).toBe("42501");
      expect(await codeOf(forTenant(ctx, (db) => db.query("DELETE FROM audit_log WHERE org_id = $1", [manager.orgId]), { write: true }))).toBe("42501");
    } finally {
      await cleanUp(manager.orgId);
    }
  });
});
