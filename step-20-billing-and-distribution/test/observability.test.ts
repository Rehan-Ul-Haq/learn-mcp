/// <reference types="vite/client" />
// Step 17: what we can see when something breaks, and what must never be
// there. Every call goes through the real Worker with a real sign-in, with
// every console line and every span recorded.

import { env, tracing } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DatabaseError } from "../src/db/client";
import { withSpan } from "../src/observability/spans";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { call, type Connection, connectMemberOf, connectNewUser, jwtPayload } from "./helpers/oauth";
import { putOnPlan } from "./helpers/plan";
import { rpc } from "./helpers/tasks";

type Line = Record<string, unknown> & { event: string; level: string };
type Recorded = { name: string; attributes: Record<string, unknown>; failed: boolean };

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
    return work({
      setAttributes: (more: object) => Object.assign(span.attributes, more),
      setStatus: ({ code }: { code: string }) => (span.failed = code === "error"),
    });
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
  let admin: Connection;
  let member: Connection;

  beforeAll(async () => {
    requireConnector();
    admin = await connectNewUser();
    member = await connectMemberOf(admin.orgId);
  }, 60_000);

  it("says who called which tool, how it ended and how long it took, and nothing else", async () => {
    const { lines } = await record(() => toolCall(member, "list_orders", { customer: "Secret Customer" }));
    const line = callLine(lines);
    expect(line).toEqual({
      event: "tool.call",
      tool: "list_orders",
      userId: member.userId,
      orgId: admin.orgId,
      clientId: jwtPayload(member.accessToken).azp ?? jwtPayload(member.accessToken).client_id,
      outcome: "ok",
      durationMs: expect.any(Number),
      errorType: undefined,
      level: "log",
    });
    expect(line.durationMs).toBeGreaterThan(0);
  });

  it.each([
    ["arguments that don't fit the schema", "list_orders", { limit: "many-9931" }, "invalid_input"],
    ["an argument no tool has", "list_orders", { company: "marker-9931" }, "invalid_input"],
    ["a customer that doesn't exist", "create_order", { customer: "marker-9931", items: [{ product: "marker-9931", quantity: 1 }] }, "tool_error"],
  ])("logs %s as the caller's to fix, without the values", async (_label, tool, args, errorType) => {
    const { lines, all } = await record(() => toolCall(member, tool, args));
    expect(callLine(lines)).toMatchObject({ tool, outcome: "error", errorType, level: "log" });
    expect(all).not.toContain("9931");
  });

  it("logs a tool that doesn't exist as unknown, never the name it was given", async () => {
    const { lines, all } = await record(() => toolCall(member, "marker_9931"));
    expect(callLine(lines)).toMatchObject({ tool: "unknown", outcome: "error", errorType: "unknown_tool", level: "log" });
    expect(all).not.toContain("9931");
  });

  it("logs a refusal by role as refused, not as an error", async () => {
    const { lines } = await record(() => toolCall(member, "list_company_members"));
    const line = callLine(lines);
    expect(line).toMatchObject({ tool: "list_company_members", outcome: "refused", level: "log" });
    expect(line.errorType).toBeUndefined();
  });

  it("logs our own failure at error level, naming the service", async () => {
    // A company whose database has no binding: the router refuses it.
    const broken = await connectNewUser();
    await env.AUTH_DB.prepare("INSERT INTO tenants (org_id, tier, database_binding) VALUES (?, 'enterprise', 'HYPERDRIVE_MISSING')").bind(broken.orgId).run();
    const { lines, spans } = await record(() => toolCall(broken, "list_orders"));
    expect(callLine(lines)).toMatchObject({ tool: "list_orders", outcome: "error", errorType: "database", level: "error" });
    // Step 20: the first transaction reads the plan, in the shared database, and
    // works. The company's own is the one that fails.
    expect(spans.find((span) => span.name === "db.transaction" && span.attributes["stockroom.database"] === "HYPERDRIVE_MISSING")).toMatchObject({ failed: true, attributes: { "error.type": "DatabaseError" } });
  });

  it("logs the methods that aren't tools the same way", async () => {
    const { lines } = await record(() => rpc(member.accessToken, "events/poll", { name: "order.created", arguments: {} }));
    expect(lines.filter((line) => line.event === "method.call")).toEqual([
      expect.objectContaining({ method: "events/poll", userId: member.userId, orgId: admin.orgId, durationMs: expect.any(Number) }),
    ]);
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

    const readOnly = await connectNewUser(undefined, "openid offline_access sales:read");
    const { lines: refused } = await record(() => toolCall(readOnly, "clear_draft"));
    expect(refused.find((line) => line.event === "mcp.refused")).toMatchObject({ status: 403, reason: "insufficient_scope", scope: "sales:write" });
  });
});

describe("the spans around a call", { timeout: 60_000 }, () => {
  it("shows a tool's trip to the database, statement by statement, without the SQL", async () => {
    requireConnector();
    const user = await connectNewUser();
    const { spans, all } = await record(() => toolCall(user, "list_orders", { customer: "marker-9931" }));
    // Cloudflare's own spans (D1, Durable Objects) are recorded here too.
    expect(spans.find((span) => span.name === "tool.call")).toMatchObject({
      attributes: { "gen_ai.tool.name": "list_orders", "user.id": user.userId, "stockroom.org_id": user.orgId, "stockroom.outcome": "ok" },
    });
    const transaction = spans.findIndex((span) => span.name === "db.transaction");
    expect(spans[transaction].attributes).toMatchObject({ "stockroom.database": "HYPERDRIVE", "stockroom.access": "read only" });
    expect(spans[transaction + 1].name).toBe("db.connect");
    const statements = spans.slice(transaction + 2).filter((span) => span.name === "db.query");
    expect(statements.slice(0, 2).map((span) => span.attributes["db.operation.name"])).toEqual(["BEGIN", "SELECT"]);
    expect(statements.map((span) => span.attributes["db.operation.name"])).toContain("COMMIT");
    expect(all).not.toContain("9931");
    expect(all).not.toMatch(/FROM orders|set_config/);
  });

  it("shows a report being handed to its Workflow, and an import to its queue", async () => {
    requireConnector();
    const user = await connectNewUser();
    await putOnPlan(user.orgId);
    try {
      const report = await record(() => toolCall(user, "generate_sales_report", { from_month: "2024-01", to_month: "2024-02" }));
      expect(report.spans.find((span) => span.name === "workflow.create")?.attributes).toMatchObject({ "stockroom.report_id": expect.stringMatching(/^[0-9a-f-]{36}$/) });

      const csv = "order_ref,order_date,customer,product,quantity\nA-1,2024-01-05,marker-9931,marker-9931,1";
      const args = { csv };
      let imported = await toolCall(user, "bulk_import_orders", args);
      const token = /confirmation[^A-Za-z0-9]+([A-Za-z0-9_.-]{40,})/.exec(JSON.stringify(imported.result?.content))?.[1];
      expect(token, JSON.stringify(imported)).toBeDefined();
      const sent = await record(async () => {
        imported = await toolCall(user, "bulk_import_orders", { ...args, confirmation: token });
      });
      expect(imported.result?.isError, JSON.stringify(imported)).toBeFalsy();
      expect(sent.spans.find((span) => span.name === "queue.send")?.attributes).toMatchObject({
        "messaging.destination.name": "order-imports",
        "messaging.batch.message_count": 1,
      });
      expect(sent.all).not.toContain("9931");
      expect(sent.all).not.toContain(token);
    } finally {
      await withOwnerDb(async (db) => {
        for (const table of ["order_import_rows", "order_imports", "sales_reports"]) await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [user.orgId]);
      });
    }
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

describe("every log line in src/", () => {
  it("is one JSON object that starts with its event name, so its fields can be searched", () => {
    const sources = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const lines = Object.entries(sources).flatMap(([path, text]) => [...text.matchAll(/console\.(?:log|warn|error)\((.{0,60})/gs)].map((m) => [path, m[1]] as const));
    expect(lines.length).toBeGreaterThan(40);
    const wrong = lines.filter(([path, start]) => !/^\{\s*event: "[a-z_.]+"/.test(start) && !(path.endsWith("observability/calls.ts") && start.startsWith("line)")));
    expect(wrong).toEqual([]);
  });
});
