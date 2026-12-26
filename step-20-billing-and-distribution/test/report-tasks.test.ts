// generate_sales_report as an MCP task, and the Tasks extension's three
// methods (tasks/get, tasks/update, tasks/cancel), end to end: real sign-in,
// real Workflow runs in the local runtime, against your step-20-dev branch.
//
// These tests speak raw JSON-RPC over HTTP (test/helpers/tasks.ts) instead of
// using the SDK's Client, which rejects a tools/call answered with
// resultType "task".
//
// The admin's own new company gets five orders in 2024, made as the owner
// before the tests and deleted after them. Each test starts reports as a
// fresh member, because a user builds one report at a time.

import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONFIRM_EVENT } from "../src/reports/params";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { connectMemberOf, connectNewUser, type Connection } from "./helpers/oauth";
import { putOnPlan } from "./helpers/plan";
import { type RpcError, rpc, TASKS } from "./helpers/tasks";

type Task = {
  resultType: string;
  taskId: string;
  status: "working" | "input_required" | "completed" | "failed" | "cancelled";
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number;
  inputRequests?: Record<string, { method: string; params: { mode: string; message: string; requestedSchema: unknown } }>;
  result?: { isError?: boolean; content: { text: string }[]; structuredContent?: { report_id: string; report: { orders: number; months: unknown[] } } };
  error?: RpcError;
};

const call = (c: Connection, name: string, args: Record<string, unknown>, opts?: { tasks?: boolean }) =>
  rpc(c.accessToken, "tools/call", { name, arguments: args }, opts);
const getTask = (c: Connection, taskId: string) => rpc(c.accessToken, "tasks/get", { taskId });
const cancelTask = (c: Connection, taskId: string) => rpc(c.accessToken, "tasks/cancel", { taskId });
const answer = (c: Connection, taskId: string, response: Record<string, unknown>) =>
  rpc(c.accessToken, "tasks/update", { taskId, inputResponses: { "confirm-size": response } });

// Asks for the task until it reaches one of `statuses`, waiting as
// pollIntervalMs suggests (shortened for tests), or gives up after `seconds`.
async function waitForTask(c: Connection, taskId: string, statuses: Task["status"][], seconds = 45): Promise<Task> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const { result, error } = await getTask(c, taskId);
    expect(error, JSON.stringify(error)).toBeUndefined();
    const task = result as Task;
    if (statuses.includes(task.status)) return task;
    if (Date.now() > deadline) throw new Error(`The task didn't get to ${statuses.join(" or ")} in time: ${JSON.stringify(task)}`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

const reportRow = (orgId: string, reportId: string) =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ status: string; status_reason: string | null }>(
      "SELECT status, status_reason FROM sales_reports WHERE org_id = $1 AND report_id = $2",
      [orgId, reportId],
    );
    return rows[0];
  });
const runStatus = async (id: string) => (await (await env.SALES_REPORT.get(id)).status()).status;

describe("sales reports as MCP tasks", { timeout: 120_000 }, () => {
  let admin: Connection;

  beforeAll(async () => {
    requireConnector();
    admin = await connectNewUser(); // the admin of their own new company
    await putOnPlan(admin.orgId);
    await withOwnerDb(async (db) => {
      await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Test Staples')", [admin.orgId]);
      await db.query(
        `INSERT INTO products (org_id, category_id, name, list_price)
         SELECT $1::text, category_id, 'Green Tea', 300.00 FROM categories WHERE org_id = $1`,
        [admin.orgId],
      );
      await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Test Mart', 'buyer@testmart.example', 'Lahore')", [
        admin.orgId,
      ]);
      await db.query(
        `INSERT INTO orders (org_id, order_no, customer_id, order_date)
         SELECT $1::text, 'TT-' || n, (SELECT customer_id FROM customers WHERE org_id = $1), date '2024-03-01' + n * 30
           FROM generate_series(1, 5) AS n`,
        [admin.orgId],
      );
      await db.query(
        `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
         SELECT o.org_id, o.order_id, p.product_id, 2, p.list_price
           FROM orders AS o JOIN products AS p ON p.org_id = o.org_id WHERE o.org_id = $1`,
        [admin.orgId],
      );
    });
  }, 60_000);

  afterAll(async () => {
    if (!admin) return;
    await withOwnerDb(async (db) => {
      for (const table of ["event_outbox", "sales_reports", "orders", "products", "categories", "customers"]) {
        await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [admin.orgId]);
      }
    });
  });

  it("declares the Tasks extension in server/discover", async () => {
    const { result, error } = await rpc(admin.accessToken, "server/discover", {});
    expect(error).toBeUndefined();
    expect((result as { capabilities: { extensions?: Record<string, unknown> } }).capabilities.extensions?.[TASKS]).toEqual({});
  });

  it("answers a Tasks client with a task handle at once, and tasks/get follows it to the saved report", async () => {
    const member = await connectMemberOf(admin.orgId);
    const { result, error } = await call(member, "generate_sales_report", { from_month: "2024-01", to_month: "2024-12" });
    expect(error, JSON.stringify(error)).toBeUndefined();
    const created = result as Task;
    expect(created).toMatchObject({ resultType: "task", status: "working" });
    expect(created.taskId).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.ttlMs).toBeGreaterThan(0);

    // The task is durable before the handle comes back: tasks/get finds it at once.
    const first = await getTask(member, created.taskId);
    expect(first.error).toBeUndefined();
    expect(first.result).toMatchObject({ resultType: "complete", taskId: created.taskId });

    // Its handle is its Workflow run's ID.
    expect(["queued", "running", "waiting", "complete"]).toContain(await runStatus(created.taskId));

    const done = await waitForTask(member, created.taskId, ["completed", "failed", "cancelled"]);
    expect(done.status, JSON.stringify(done)).toBe("completed");
    expect(done.result?.isError).toBeFalsy();
    expect(done.result?.structuredContent?.report.orders).toBe(5);
    expect(done.result?.structuredContent?.report.months).toHaveLength(12);
    expect(done.result?.content[0].text).toMatch(/is built and saved/);
    // The task is complete once saved; approval carries on outside it.
    expect((await reportRow(admin.orgId, created.taskId)).status).toBe("awaiting_approval");
  });

  it("answers a client without Tasks with the report's ID, never with a task", async () => {
    const member = await connectMemberOf(admin.orgId);
    const { result, error } = await call(member, "generate_sales_report", { from_month: "2024-03", to_month: "2024-08" }, { tasks: false });
    expect(error).toBeUndefined();
    expect(result?.resultType).toBe("complete");
    const reportId = (result?.structuredContent as { report_id: string }).report_id;
    expect(reportId).toMatch(/^[0-9a-f-]{36}$/);
    // The step 13 status tool still follows it.
    const status = await call(member, "get_report_status", { report_id: reportId }, { tasks: false });
    expect((status.result?.structuredContent as { from_month: string }).from_month).toBe("2024-03");
  });

  it("asks a client without Tasks to confirm a report longer than a year, then builds it once confirmed", async () => {
    const member = await connectMemberOf(admin.orgId);
    const args = { from_month: "2023-07", to_month: "2024-12" };
    const first = await call(member, "generate_sales_report", args, { tasks: false });
    expect(first.result?.structuredContent).toEqual({ needs_confirmation: true, months: 18, orders: 5 });
    // Nothing started: the question alone made no report (step 18: a normal answer, not an error).
    expect((await call(member, "get_report_status", {}, { tasks: false })).result?.structuredContent).toEqual({ started: false });

    const second = await call(member, "generate_sales_report", { ...args, confirm_large_report: true }, { tasks: false });
    const reportId = (second.result?.structuredContent as { report_id: string }).report_id;
    expect(reportId).toBeDefined();
    const row = await reportRow(admin.orgId, reportId);
    expect(row.status).not.toBe("awaiting_confirmation"); // confirmed already: no question
  });

  it("refuses another company's and a colleague's task ID, and a made-up one, with -32602", async () => {
    const owner = await connectMemberOf(admin.orgId);
    const colleague = await connectMemberOf(admin.orgId);
    const outsider = await connectNewUser(); // admin of a different company
    const { result } = await call(owner, "generate_sales_report", { from_month: "2023-07", to_month: "2024-12" });
    const taskId = (result as Task).taskId;
    await waitForTask(owner, taskId, ["input_required"]);

    for (const other of [outsider, colleague]) {
      expect((await getTask(other, taskId)).error?.code).toBe(-32602);
      expect((await cancelTask(other, taskId)).error?.code).toBe(-32602);
      expect((await answer(other, taskId, { action: "accept", content: { confirm: true } })).error?.code).toBe(-32602);
    }
    expect((await getTask(owner, crypto.randomUUID())).error).toMatchObject({ code: -32602, message: "Failed to retrieve task: Task not found" });
    // None of that touched the owner's task: still asking, its run not terminated.
    expect((await waitForTask(owner, taskId, ["input_required"])).status).toBe("input_required");
    expect(await runStatus(taskId)).not.toBe("terminated");
    expect((await reportRow(admin.orgId, taskId)).status).toBe("awaiting_confirmation");
    await cancelTask(owner, taskId);
  });

  it("asks for confirmation of an 18-month report through input_required, and builds it once the user accepts", async () => {
    const member = await connectMemberOf(admin.orgId);
    const { result } = await call(member, "generate_sales_report", { from_month: "2023-07", to_month: "2024-12" });
    const taskId = (result as Task).taskId;

    const asking = await waitForTask(member, taskId, ["input_required"]);
    const question = asking.inputRequests?.["confirm-size"];
    expect(question?.method).toBe("elicitation/create");
    expect(question?.params.mode).toBe("form");
    // The form states the size: the months and the order count.
    expect(question?.params.message).toMatch(/July 2023 to December 2024 \(18 months\), 5 orders/);
    // The run waits for the answer (the local runtime reports a run asleep in
    // waitForEvent as "running"; Cloudflare reports "waiting").
    expect(["waiting", "running"]).toContain(await runStatus(taskId));

    expect((await answer(member, taskId, { action: "accept", content: { confirm: true } })).error).toBeUndefined();
    const done = await waitForTask(member, taskId, ["completed", "failed", "cancelled"]);
    expect(done.status, JSON.stringify(done)).toBe("completed");
    expect(done.result?.structuredContent?.report.months).toHaveLength(18);
    expect(done.result?.structuredContent?.report.orders).toBe(5);
  });

  it("cancels the report when the user declines the size", async () => {
    const member = await connectMemberOf(admin.orgId);
    const { result } = await call(member, "generate_sales_report", { from_month: "2023-07", to_month: "2024-12" });
    const taskId = (result as Task).taskId;
    await waitForTask(member, taskId, ["input_required"]);

    await answer(member, taskId, { action: "decline" });
    const done = await waitForTask(member, taskId, ["completed", "failed", "cancelled"]);
    expect(done).toMatchObject({ status: "cancelled", statusMessage: "Cancelled: you chose not to build a report this size." });
  });

  it("cancels a task while it is building, by terminating its Workflow run", async () => {
    // Every run in this test: the first page "fails" once, so the run sits
    // in its retry delay (10 seconds), still building, while it is cancelled.
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    await workflow.modifyAll(async (m) => {
      await m.mockStepError({ name: "read orders page 1" }, new Error("Neon didn't answer"), 1);
    });
    const member = await connectMemberOf(admin.orgId);
    const { result } = await call(member, "generate_sales_report", { from_month: "2024-01", to_month: "2024-12" });
    const taskId = (result as Task).taskId;
    const working = await waitForTask(member, taskId, ["working"]);
    expect(working.status).toBe("working");
    expect(["queued", "running", "waiting"]).toContain(await runStatus(taskId));

    expect((await cancelTask(member, taskId)).error).toBeUndefined();
    expect(await runStatus(taskId)).toBe("terminated");
    expect((await getTask(member, taskId)).result).toMatchObject({ status: "cancelled", statusMessage: "Cancelled: you cancelled it." });
    // The run never got to save anything.
    const saved = await withOwnerDb(
      async (db) => (await db.query("SELECT status, totals FROM sales_reports WHERE org_id = $1 AND report_id = $2", [admin.orgId, taskId])).rows[0],
    );
    expect(saved).toEqual({ status: "cancelled", totals: null });
  });

  it("cancels a task waiting for confirmation, by terminating its Workflow run", async () => {
    const member = await connectMemberOf(admin.orgId);
    const { result } = await call(member, "generate_sales_report", { from_month: "2023-07", to_month: "2024-12" });
    const taskId = (result as Task).taskId;
    await waitForTask(member, taskId, ["input_required"]); // a run that would otherwise wait for hours

    expect((await cancelTask(member, taskId)).error).toBeUndefined();
    const done = await waitForTask(member, taskId, ["cancelled", "completed", "failed"], 10);
    expect(done).toMatchObject({ status: "cancelled", statusMessage: "Cancelled: you cancelled it." });
    expect(await runStatus(taskId)).toBe("terminated");
    expect(await reportRow(admin.orgId, taskId)).toEqual({ status: "cancelled", status_reason: "Cancelled: you cancelled it." });
    // A cancelled task stays cancelled: a late answer changes nothing.
    expect((await answer(member, taskId, { action: "accept", content: { confirm: true } })).error).toBeUndefined();
    expect((await getTask(member, taskId)).result).toMatchObject({ status: "cancelled" });
  });

  it("cancels the task, with the reason, when its user is removed from the company while it waits", async () => {
    const member = await connectMemberOf(admin.orgId);
    const { result } = await call(member, "generate_sales_report", { from_month: "2023-07", to_month: "2024-12" });
    const taskId = (result as Task).taskId;
    await waitForTask(member, taskId, ["input_required"]);

    // The user is removed while the question waits...
    await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?").bind(admin.orgId, member.userId).run();
    // ...so they can't answer through the server any more (their token no
    // longer names a company they belong to)...
    const refused = await answer(member, taskId, { action: "accept", content: { confirm: true } });
    expect(refused.result).toBeUndefined();
    // ...and an answer that was already on its way (sent just before the
    // removal) reaches the run, which checks membership when it arrives.
    await (await env.SALES_REPORT.get(taskId)).sendEvent({
      type: CONFIRM_EVENT,
      payload: { userId: member.userId, accepted: true, requestId: "test-late-answer" },
    });
    for (let i = 0; i < 30; i++) {
      if ((await reportRow(admin.orgId, taskId)).status !== "awaiting_confirmation") break;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    expect(await reportRow(admin.orgId, taskId)).toEqual({
      status: "cancelled",
      status_reason: "Cancelled: the user who started it is no longer a member of the company.",
    });
    // Nothing was read or saved for them.
    const saved = await withOwnerDb(
      async (db) => (await db.query("SELECT totals FROM sales_reports WHERE org_id = $1 AND report_id = $2", [admin.orgId, taskId])).rows[0],
    );
    expect(saved).toEqual({ totals: null });
  });
});
