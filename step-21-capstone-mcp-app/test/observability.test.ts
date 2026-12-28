/// <reference types="vite/client" />
// What we can see when something breaks, and what must never be
// there. Every call goes through the real Worker with a real sign-in, with
// every console line and every span recorded.

import { AsyncLocalStorage } from "node:async_hooks";
import { tracing } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DatabaseError } from "../src/db/client";
import { withSpan } from "../src/observability/spans";
import { sendReminder } from "../src/reminders/email";
import { requireConnector } from "./helpers/db";
import { deleteCompanies, seed } from "./helpers/inventory";
import { call, type Connection, connectMemberOf, connectNewUser, jwtPayload } from "./helpers/oauth";
import { rpc } from "./helpers/rpc";

type Line = Record<string, unknown> & { event: string; level: string };
type Recorded = { name: string; attributes: Record<string, unknown>; failed: boolean };
// Which span each one is inside. An earlier call's audit row is written in the
// background and can land in the middle of a recording, so position proves nothing.
const inside = new AsyncLocalStorage<Recorded>();
const parentOf = new WeakMap<Recorded, Recorded | undefined>();

afterEach(() => {
  vi.restoreAllMocks();
});

// Every log line and span while `work` runs.
async function record(work: () => Promise<unknown>): Promise<{ lines: Line[]; spans: Recorded[]; all: string }> {
  const lines: Line[] = [];
  const spans: Recorded[] = [];
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push({ ...(typeof args[0] === "object" ? args[0] : { text: args.join(" ") }), level } as Line);
    });
  }
  const enterSpan = (name: string, work: (span: unknown) => unknown) => {
    const span: Recorded = { name, attributes: {}, failed: false };
    spans.push(span);
    parentOf.set(span, inside.getStore());
    return inside.run(span, () =>
      work({
        setAttributes: (more: object) => Object.assign(span.attributes, more),
        setStatus: ({ code }: { code: string }) => (span.failed = code === "error"),
      }),
    );
  };
  vi.spyOn(tracing, "enterSpan").mockImplementation(enterSpan as typeof tracing.enterSpan);
  await work();
  return { lines, spans, all: JSON.stringify([lines, spans]) };
}

const toolCall = (user: Connection, name: string, args: Record<string, unknown> = {}) => rpc(user.accessToken, "tools/call", { name, arguments: args });
const callLine = (lines: Line[]) => {
  const found = lines.filter((line) => line.event === "tool.call");
  expect(found).toHaveLength(1); // one call, one line
  return found[0];
};

describe("what each tool call logs", { timeout: 60_000 }, () => {
  let manager: Connection;
  let staff: Connection;

  beforeAll(async () => {
    requireConnector();
    manager = await connectNewUser();
    staff = await connectMemberOf(manager.orgId);
  }, 60_000);

  it("says who called which tool, how it ended and how long it took, and nothing else", async () => {
    const { lines } = await record(() => toolCall(staff, "get_company_settings"));
    const line = callLine(lines);
    expect(line).toEqual({
      event: "tool.call",
      tool: "get_company_settings",
      userId: staff.userId,
      orgId: manager.orgId,
      clientId: jwtPayload(staff.accessToken).azp ?? jwtPayload(staff.accessToken).client_id,
      outcome: "ok",
      durationMs: expect.any(Number),
      errorType: undefined,
      level: "log",
    });
    expect(line.durationMs).toBeGreaterThan(0);
  });

  it.each([
    ["arguments that don't fit the schema", "list_audit_log", { days: "many-9931" }, "invalid_input"],
    ["an argument no tool has", "get_company_settings", { company: "marker-9931" }, "invalid_input"],
  ])("logs %s as the caller's to fix, without the values", async (_label, tool, args, errorType) => {
    const { lines, all } = await record(() => toolCall(staff, tool, args));
    expect(callLine(lines)).toMatchObject({ tool, outcome: "error", errorType, level: "log" });
    expect(all).not.toContain("9931");
  });

  it("logs a request the tool said no to as the caller's to fix, without the email in it", async () => {
    const email = `taken-9931-${crypto.randomUUID()}@example.com`;
    const boss = await connectNewUser(email);
    const { lines, all } = await record(() => toolCall(boss, "invite_member", { email })); // already in the company
    expect(callLine(lines)).toMatchObject({ tool: "invite_member", outcome: "error", errorType: "tool_error", level: "log" });
    expect(all).not.toContain("9931");
  });

  it("logs a tool that doesn't exist as unknown, never the name it was given", async () => {
    const { lines, all } = await record(() => toolCall(staff, "marker_9931"));
    expect(callLine(lines)).toMatchObject({ tool: "unknown", outcome: "error", errorType: "unknown_tool", level: "log" });
    expect(all).not.toContain("9931");
  });

  it("logs a refusal by role as refused, not as an error", async () => {
    const { lines } = await record(() => toolCall(staff, "list_company_members"));
    const line = callLine(lines);
    expect(line).toMatchObject({ tool: "list_company_members", outcome: "refused", level: "log" });
    expect(line.errorType).toBeUndefined();
  });

  it("logs our own failure at error level, naming the service", async () => {
    vi.spyOn(Client.prototype, "query").mockRejectedValue(Object.assign(new Error("terminating connection 9931"), { code: "57P01" }));
    const { lines, spans, all } = await record(() => toolCall(staff, "get_company_settings"));
    expect(callLine(lines)).toMatchObject({ tool: "get_company_settings", outcome: "error", errorType: "database", level: "error" });
    expect(spans.find((span) => span.name === "db.transaction")).toMatchObject({ failed: true, attributes: { "error.type": "DatabaseError" } });
    expect(all).not.toContain("9931");
  });

  it("logs a request stopped at the door with its reason, and no token", async () => {
    const post = (token?: string) =>
      call("/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
    const { lines, all } = await record(async () => {
      await post();
      await post("made-up-9931");
    });
    expect(lines.filter((line) => line.event === "mcp.refused")).toEqual([
      expect.objectContaining({ status: 401, reason: "not_signed_in" }),
      expect.objectContaining({ status: 401 }),
    ]);
    expect(all).not.toContain("9931");

    const readOnly = await connectNewUser(undefined, "openid offline_access inventory:read");
    const { lines: refused } = await record(() => toolCall(readOnly, "invite_member", { email: "someone@example.com" }));
    expect(refused.find((line) => line.event === "mcp.refused")).toMatchObject({ status: 403, reason: "insufficient_scope", scope: "company:admin" });
  });
});

describe("the spans around a call", { timeout: 60_000 }, () => {
  it("shows a tool's trip to the database, statement by statement, without the SQL", async () => {
    requireConnector();
    const user = await connectNewUser();
    const { spans, all } = await record(() => toolCall(user, "list_audit_log", { action: "marker_tool" }));
    // Cloudflare's own spans (D1) are recorded here too.
    const tool = spans.find((span) => span.name === "tool.call")!;
    expect(tool).toMatchObject({
      attributes: { "gen_ai.tool.name": "list_audit_log", "user.id": user.userId, "stockroom.org_id": user.orgId, "stockroom.outcome": "ok" },
    });
    const childrenOf = (parent: Recorded) => spans.filter((span) => parentOf.get(span) === parent);
    const [transaction] = childrenOf(tool).filter((span) => span.name === "db.transaction");
    expect(transaction.attributes).toMatchObject({ "stockroom.org_id": user.orgId, "stockroom.access": "read only" });
    // Set the company, then the tool's one query.
    expect(childrenOf(transaction).map((span) => span.attributes["db.operation.name"] ?? span.name)).toEqual(["db.connect", "BEGIN", "SELECT", "SELECT", "COMMIT"]);
    expect(all).not.toMatch(/marker_tool|FROM audit_log|set_config/);
  });

  it("names a failure without quoting it", async () => {
    const quoting = Object.assign(new Error("Key (email)=(someone@example.com) already exists"), { code: "23505" });
    const { spans, all } = await record(() => withSpan("db.query", {}, () => Promise.reject(quoting)).catch(() => {}));
    expect(spans).toEqual([{ name: "db.query", attributes: { "error.type": "Error", "error.code": "23505" }, failed: true }]);
    expect(all).not.toContain("someone@example.com");
    // And the caller still gets the error itself.
    await expect(withSpan("x", {}, () => Promise.reject(new DatabaseError("no", "08006")))).rejects.toThrow(DatabaseError);
  });
});

describe("the reminders, which run with nobody watching", { timeout: 90_000 }, () => {
  it("leave a line that ties the run to the call that started it, and a span for starting and for waking it", async () => {
    requireConnector();
    const user = await connectNewUser();
    await seed(user.orgId, "hardware");
    try {
      let order_no = "";
      const raised = await record(async () => {
        const { result } = await toolCall(user, "create_purchase_order", { supplier: "Karachi Fasteners Co", items: [{ product: "ANC-M10", quantity: 50 }], notes: "marker-9931" });
        order_no = (result!.structuredContent as { order_no: string }).order_no;
      });
      expect(raised.lines.find((line) => line.event === "reminder.started")).toEqual({
        event: "reminder.started", orgId: user.orgId, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/), orderNo: order_no, level: "log",
      });
      expect(raised.spans.find((span) => span.name === "workflow.create")).toMatchObject({ failed: false, attributes: { "stockroom.org_id": user.orgId } });
      const sent = await record(() => toolCall(user, "mark_purchase_order_sent", { order_no }));
      expect(sent.spans.find((span) => span.name === "workflow.send_event")).toMatchObject({ failed: false });
      expect(raised.all + sent.all).not.toMatch(/9931|Karachi|ANC-M10/);
    } finally {
      await deleteCompanies([user.orgId]);
    }
  });

  it("name a refused email by its code, never by the address", async () => {
    const refusing = { send: () => Promise.reject(Object.assign(new Error("someone@example.com is suppressed"), { code: "E_RECIPIENT_SUPPRESSED" })) };
    const mail = { binding: refusing as unknown as SendEmail, from: "reminders@stockroom.example" };
    const { lines, spans, all } = await record(() => sendReminder(mail, "someone@example.com", { orderNo: "PO-261227-7KQ2M", kind: "late", days: 1 }));
    expect(lines).toEqual([{ event: "reminder.email_refused", code: "E_RECIPIENT_SUPPRESSED", level: "error" }]);
    expect(spans).toEqual([{ name: "email.send", failed: true, attributes: { "stockroom.reminder": "late", "error.type": "Error", "error.code": "E_RECIPIENT_SUPPRESSED" } }]);
    expect(all).not.toContain("someone@example.com");
  });
});

describe("every log line in src/", () => {
  it("is one JSON object that starts with its event name, so its fields can be searched", () => {
    const sources = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const lines = Object.entries(sources).flatMap(([path, text]) => [...text.matchAll(/console\.(?:log|warn|error)\((.{0,60})/gs)].map((m) => [path, m[1]] as const));
    expect(lines.length).toBeGreaterThan(5);
    const wrong = lines.filter(([path, start]) => !/^\{\s*event: "[a-z_.]+"/.test(start) && !(path.endsWith("observability/calls.ts") && start.startsWith("line)")));
    expect(wrong).toEqual([]);
  });
});
