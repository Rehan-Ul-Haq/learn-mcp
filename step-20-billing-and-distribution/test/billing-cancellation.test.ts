// Step 20, instruction 5, attack 6: a company cancels while its work is still
// under way. The other five are in test/billing-attacks.test.ts.
//
//   npm run test:billing
//
// Work started on a paid plan must not be finished on a plan the company no
// longer has: it stops at its next run-time check. Each test buys a plan,
// starts the work with the real tool, then sends Stripe's signed cancellation.

import { createExecutionContext, createMessageBatch, getQueueResult, introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { OrderImportMessage } from "../src/imports/messages";
import worker from "../src/index";
import { namesFor } from "../src/names";
import { CONFIRM_KEY } from "../src/tasks/report-task";
import { buy, later, rows, useBilling } from "./helpers/billing";
import { confirmationToken } from "./helpers/confirm";
import { withOwnerDb } from "./helpers/db";
import { type Connection, connectBrowser } from "./helpers/oauth";
import { sendEvent } from "./helpers/stripe";
import { type Rpc, rpc } from "./helpers/tasks";

useBilling();

const busy: string[] = []; // companies whose rows need deleting
afterAll(() =>
  withOwnerDb(async (db) => {
    for (const table of ["event_outbox", "order_import_rows", "order_imports", "order_items", "orders", "products", "categories", "customers", "sales_reports", "audit_log"]) {
      await db.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [busy]);
    }
  }),
);

const tool = (who: Connection, name: string, args: Record<string, unknown> = {}, options: { tasks?: boolean } = {}) =>
  rpc(who.accessToken, "tools/call", { name, arguments: args }, { tasks: false, ...options });
const textOf = (answer: Rpc) => ((answer.result?.content ?? []) as { text?: string }[]).map((c) => c.text ?? "").join(" ");

// Stripe says the subscription has ended, as it does when a cancellation takes effect.
async function cancel(subscription: { id: string; status: string }): Promise<void> {
  subscription.status = "canceled";
  expect((await sendEvent({ type: "customer.subscription.deleted", object: { id: subscription.id }, created: later(5) })).status).toBe(200);
}

describe("6. the subscription is cancelled while work is under way", { timeout: 120_000 }, () => {
  const customer = async (plan: "pro" | "team") => {
    const bought = await buy(plan);
    busy.push(bought.orgId);
    return { ...bought, connection: await connectBrowser(bought.browser, bought.userId, bought.orgId) };
  };
  const report = async (reportId: string) => (await rows<{ status: string; status_reason: string }>("SELECT status, status_reason FROM sales_reports WHERE report_id = $1", [reportId]))[0];
  async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
    const deadline = Date.now() + 40_000;
    for (;;) {
      const value = await read();
      if (done(value)) return value;
      if (Date.now() > deadline) throw new Error(`Still ${JSON.stringify(value)}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  it("a queued import stops at its next order: what was saved stays, and nothing more is", async () => {
    const { connection, orgId, subscription } = await customer("pro");
    await withOwnerDb(async (db) => {
      await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Test Staples')", [orgId]);
      await db.query("INSERT INTO products (org_id, category_id, name, list_price) SELECT org_id, category_id, 'Green Tea', 300 FROM categories WHERE org_id = $1", [orgId]);
      await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Test Mart', 'buyer@testmart.example', 'Lahore')", [orgId]);
    });
    // Hold the messages back, so the test decides when each is delivered.
    const held: OrderImportMessage[] = [];
    const queue = vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation((async (messages: Iterable<{ body: OrderImportMessage }>) => {
      for (const { body } of messages) held.push(body);
    }) as unknown as typeof env.ORDER_IMPORTS.sendBatch);
    const csv = ["order_ref,order_date,customer,product,quantity", ...["A-1", "A-2", "A-3"].map((ref) => `${ref},2025-01-02,Test Mart,Green Tea,1`)].join("\n");
    const asked = await tool(connection, "bulk_import_orders", { csv });
    const started = await tool(connection, "bulk_import_orders", { csv, confirmation: confirmationToken(asked.result) });
    expect(started.result?.isError, textOf(started)).toBeFalsy();
    queue.mockRestore();
    expect(held).toHaveLength(1);
    expect(held[0].planRank).toBe(1); // started on Pro

    const deliver = async (body: OrderImportMessage) => {
      const batch = createMessageBatch(namesFor(env.WORKER_NAME).importQueue, [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body }]);
      await worker.queue(batch, env);
      return getQueueResult(batch, createExecutionContext());
    };
    const saved = async () => (await rows<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]))[0].n;
    await deliver({ ...held[0], orders: held[0].orders.slice(0, 1) });
    expect(await saved()).toBe(1);

    await cancel(subscription);
    const result = await deliver(held[0]);
    expect(result.explicitAcks).toHaveLength(1); // finished with, not tried again
    expect(await saved()).toBe(1);
    expect(await rows("SELECT status, status_reason FROM order_imports WHERE org_id = $1", [orgId])).toEqual([
      { status: "refused", status_reason: "Stopped: the company's plan changed to Free after it was started." },
    ]);
  });

  it("a report still being built stops at its next step", async () => {
    // 18 months on Team: the run waits for its starter to confirm the size,
    // which is where the cancellation catches it.
    const { connection, subscription } = await customer("team");
    const created = await tool(connection, "generate_sales_report", { from_month: "2023-07", to_month: "2024-12" }, { tasks: true });
    const taskId = String(created.result?.taskId);
    expect(created.result?.resultType, JSON.stringify(created)).toBe("task");
    await waitFor(() => report(taskId), (row) => row.status === "awaiting_confirmation");

    await cancel(subscription);
    const answer = { inputResponses: { [CONFIRM_KEY]: { action: "accept", content: { confirm: true } } } };
    const updated = await rpc(connection.accessToken, "tasks/update", { taskId, ...answer });
    expect(updated.error).toBeUndefined();
    const ended = await waitFor(() => report(taskId), (row) => row.status !== "awaiting_confirmation");
    expect(ended).toEqual({ status: "cancelled", status_reason: "Cancelled: the company's plan changed to Free after it was started." });
  });

  it("a finished report waiting for approval isn't published", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    await workflow.modifyAll(async (m) => {
      await m.disableSleeps();
    });
    const { connection, subscription } = await customer("pro");
    const started = await tool(connection, "generate_sales_report", { from_month: "2024-01", to_month: "2024-06" });
    const { report_id: reportId } = started.result!.structuredContent as { report_id: string };
    await waitFor(() => report(reportId), (row) => row.status === "awaiting_approval");

    await cancel(subscription);
    const asked = await tool(connection, "approve_report", { report_id: reportId });
    const token = confirmationToken(asked.result);
    if (token) await tool(connection, "approve_report", { report_id: reportId, confirmation: token });
    const ended = await waitFor(() => report(reportId), (row) => row.status !== "awaiting_approval");
    expect(ended).toEqual({ status: "refused", status_reason: "Stopped: the company's plan changed to Free after it was started." });
  });
});
