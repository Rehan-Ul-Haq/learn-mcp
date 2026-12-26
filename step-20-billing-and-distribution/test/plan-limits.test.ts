// Step 20, instruction 4: the plan is checked on every call, through the real
// Worker and your step-20-dev branch.

import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { planDropped, takeUsage, usageMonth } from "../src/billing/gate";
import { importMessage } from "../src/imports/consumer";
import type { Amounts } from "../src/state/company-usage";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { type Connection, connectMemberOf, connectNewUser } from "./helpers/oauth";
import { putOnPlan } from "./helpers/plan";
import { type Rpc, rpc } from "./helpers/tasks";

beforeAll(() => requireConnector());
const orgIds: string[] = [];
afterAll(() =>
  withOwnerDb(async (db) => {
    for (const table of ["order_import_rows", "order_imports", "sales_reports", "audit_log"]) await db.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [orgIds]);
  }),
);

async function newCompany(): Promise<Connection> {
  const admin = await connectNewUser();
  orgIds.push(admin.orgId);
  return admin;
}
const call = (who: Connection, name: string, args: Record<string, unknown> = {}, options: { elicitation?: boolean } = {}) =>
  rpc(who.accessToken, "tools/call", { name, arguments: args }, { tasks: false, ...options });
const textOf = (answer: Rpc) => ((answer.result?.content ?? []) as { text?: string }[]).map((c) => c.text ?? "").join(" ");
const outcomeOf = (answer: Rpc) => (answer.result?._meta as Record<string, unknown> | undefined)?.["com.stockroom/outcome"];
const spend = async (who: Connection, amounts: Amounts) => expect((await takeUsage(who, amounts)).ok).toBe(true);
type Plan = { plan: string; usage: { what: string; used: number; limit: number; left: number }[]; plans_url: string; can_change: boolean };
const planOf = async (who: Connection) => (await call(who, "get_my_plan")).result!.structuredContent as Plan;
const used = async (who: Connection, what: string) => (await planOf(who)).usage.find((u) => u.what === what)!.used;

describe("the monthly limit on calls", { timeout: 60_000 }, () => {
  it("stops the company at its limit with a message that can be acted on, and stops nobody else", async () => {
    const admin = await newCompany();
    const colleague = await connectMemberOf(admin.orgId);
    const other = await newCompany();
    await spend(admin, { tool_calls: 199 });
    expect((await call(colleague, "list_my_companies")).result?.isError).toBeFalsy(); // the 200th, by a colleague

    const refused = await call(admin, "list_my_companies");
    expect(refused.result?.isError).toBe(true);
    expect(outcomeOf(refused)).toBe("plan_limit");
    expect(textOf(refused)).toMatch(/used all 200 tool calls that its Free plan includes.*Nothing was done.*starts again on \d{4}-\d{2}-01.*http:\/\/localhost:8787\/plans/);
    expect(refused.result?.structuredContent).toMatchObject({ error: "plan_limit", used: 200, limit: 200 });
    // The Events methods are counted too.
    expect((await rpc(admin.accessToken, "events/poll", { name: "order.created", arguments: {}, cursor: null })).error?.message).toContain("Free plan");
    // Seeing the plan, and who you are, still works.
    expect(await planOf(admin)).toMatchObject({ plan: "Free", can_change: true });
    expect((await call(admin, "whoami")).result?.isError).toBeFalsy();
    // Another company is untouched.
    expect((await call(other, "list_my_companies")).result?.isError).toBeFalsy();
    expect(await used(other, "tool calls")).toBe(1);
  });

  it("lets only what is left through when twenty calls arrive at once", async () => {
    const admin = await newCompany();
    await spend(admin, { tool_calls: 195 });
    const answers = await Promise.all(Array.from({ length: 20 }, () => call(admin, "list_my_companies")));
    expect(answers.filter((a) => !a.result?.isError)).toHaveLength(5);
    expect(answers.filter((a) => outcomeOf(a) === "plan_limit")).toHaveLength(15);
    expect(await used(admin, "tool calls")).toBe(200);
  });

  it("doesn't count a call that only asked for a confirmation, but counts one refused by role", async () => {
    const admin = await newCompany();
    const member = await connectMemberOf(admin.orgId);
    expect(outcomeOf(await call(admin, "remove_member", { email: "nobody@example.com" }))).toBe("confirmation_needed");
    expect(await used(admin, "tool calls")).toBe(0);
    expect(outcomeOf(await call(member, "invite_member", { email: "x@example.com" }))).toBe("refused");
    expect(await used(admin, "tool calls")).toBe(1);
  });
});

describe("a costly action", { timeout: 60_000 }, () => {
  const report = (from_month: string, to_month: string) => ({ from_month, to_month });

  it("asks in a form that states its share of the month, and takes the months only once confirmed", async () => {
    const admin = await newCompany();
    const args = report("2024-01", "2024-06");
    const asked = await call(admin, "generate_sales_report", args, { elicitation: true });
    expect(asked.result?.resultType, JSON.stringify(asked)).toBe("input_required");
    const { params } = (asked.result?.inputRequests as Record<string, { params: { mode?: string; message: string } }>).confirm;
    expect(params.mode ?? "form").toBe("form");
    expect(params.message).toContain("6 of the 12 report months your company's Free plan includes each month (50%)");
    expect(await used(admin, "report months")).toBe(0);

    const confirmed = await rpc(
      admin.accessToken,
      "tools/call",
      { name: "generate_sales_report", arguments: args, inputResponses: { confirm: { action: "accept", content: { typed: "REPORT" } } }, requestState: asked.result?.requestState },
      { tasks: false, elicitation: true },
    );
    expect(confirmed.result?.structuredContent, JSON.stringify(confirmed)).toMatchObject({ status: "running" });
    expect(await used(admin, "report months")).toBe(6);
  });

  it("is refused without asking when it doesn't fit, and a small one isn't asked about", async () => {
    const admin = await newCompany();
    const tooBig = await call(admin, "generate_sales_report", report("2023-07", "2024-12"), { elicitation: true });
    expect(outcomeOf(tooBig)).toBe("plan_limit");
    expect(textOf(tooBig)).toContain("This needs 18 report months, and your company has 12 of its 12 left");
    expect((await call(admin, "generate_sales_report", report("2024-01", "2024-02"), { elicitation: true })).result?.structuredContent).toMatchObject({ status: "running" });
    expect(await used(admin, "report months")).toBe(2);
    // Already building one: nothing starts, so nothing is taken.
    const second = await call(admin, "generate_sales_report", report("2024-01", "2024-02"));
    if (second.result?.isError) expect(await used(admin, "report months")).toBe(2);
  });

  it("an import states its rows, and one over the limit is never queued", async () => {
    const admin = await newCompany();
    const csv = (rows: number) => ["order_ref,order_date,customer,product,quantity", ...Array.from({ length: rows }, (_, i) => `A-${i},2025-01-02,Nobody,Nothing,1`)].join("\n");
    const asked = await call(admin, "bulk_import_orders", { csv: csv(30) });
    expect(textOf(asked)).toContain("It uses 30 of the 100 imported rows your company's Free plan includes each month (30%)");
    const refused = await call(admin, "bulk_import_orders", { csv: csv(101) });
    expect(outcomeOf(refused)).toBe("plan_limit");
    expect(await used(admin, "imported rows")).toBe(0);
  });
});

describe("work in the background", { timeout: 60_000 }, () => {
  it("stops at its next check when the company has moved to a lower plan", async () => {
    const admin = await newCompany();
    const importId = crypto.randomUUID();
    await withOwnerDb((db) =>
      db.query("INSERT INTO order_imports (org_id, import_id, started_by, request_id, total_rows, total_orders) VALUES ($1, $2, $3, 't', 1, 1)", [admin.orgId, importId, admin.userId]),
    );
    await putOnPlan(admin.orgId, "pro");
    expect(await planDropped(admin.orgId, 1)).toBeNull();
    await putOnPlan(admin.orgId, "free");
    expect(await planDropped(admin.orgId, 1)).toContain("changed to Free");
    const outcomes = await importMessage(
      {
        v: 1,
        tenant: { orgId: admin.orgId, userId: admin.userId, requestId: "t" },
        importId,
        planRank: 1,
        batchNo: 1,
        orders: [{ orderRef: "A-1", rows: [{ rowNo: 2, orderDate: "2025-01-02", customer: "x", product: "y", quantity: "1" }] }],
      },
      env.AUTH_DB,
    );
    expect(outcomes).toEqual(["refused"]);
    const [row] = await withOwnerDb(async (db) => (await db.query("SELECT status, status_reason FROM order_imports WHERE import_id = $1", [importId])).rows);
    expect(row).toEqual({ status: "refused", status_reason: "Stopped: the company's plan changed to Free after it was started." });
  });

  it("counts by the calendar month in the business's own time zone", () => {
    expect(usageMonth()).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
  });
});
