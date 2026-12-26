// generate_sales_report, get_report_status and approve_report, called the way
// Claude or ChatGPT calls them (real sign-in, real MCP client), against your
// step-20-dev branch. The runs are real Workflow runs in the local runtime;
// get_report_status is polled until they get where the test needs them.
//
// The admin's own new company gets five orders in 2024, made as the owner
// before the tests and deleted after them.

import type { Client } from "@modelcontextprotocol/client";
import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { connectMemberOf, connectNewUser, type Connection, mcpClient } from "./helpers/oauth";
import { putOnPlan } from "./helpers/plan";
import { callConfirmed } from "./helpers/confirm";

type Result = Awaited<ReturnType<Client["callTool"]>>;
type Status = {
  report_id: string;
  year: number;
  status: string;
  status_reason: string | null;
  current_step: string | null;
  started_by_me: boolean;
  approved_by_me: boolean;
  summary: { orders: number; revenue: number; top_customers: { name: string }[] } | null;
};
const textOf = (result: Result) => (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");

describe("the sales report tools", { timeout: 90_000 }, () => {
  let admin: Connection;
  let member: Connection;
  let adminClient: Client;
  let memberClient: Client;
  const clients: Client[] = [];
  const connect = async (user: Connection) => {
    const client = await mcpClient(user.accessToken);
    clients.push(client);
    return client;
  };

  beforeAll(async () => {
    requireConnector();
    admin = await connectNewUser(); // the admin of their own new company
    await putOnPlan(admin.orgId);
    member = await connectMemberOf(admin.orgId);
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
         SELECT $1::text, 'RT-' || n, (SELECT customer_id FROM customers WHERE org_id = $1), date '2024-03-01' + n * 30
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
    adminClient = await connect(admin);
    memberClient = await connect(member);
  }, 60_000);

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.close()));
    if (!admin) return;
    await withOwnerDb(async (db) => {
      for (const table of ["event_outbox", "sales_reports", "orders", "products", "categories", "customers"]) {
        await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [admin.orgId]);
      }
    });
  });

  const start = (c: Client, args: Record<string, unknown> = { from_month: "2024-01", to_month: "2024-12" }) =>
    c.callTool({ name: "generate_sales_report", arguments: args });
  const status = (c: Client, args: Record<string, unknown> = {}) => c.callTool({ name: "get_report_status", arguments: args });
  // Step 16: approving needs the person's confirmation (test/helpers/confirm.ts).
  const approve = (c: Client, reportId: string) => callConfirmed(c, "approve_report", { report_id: reportId });

  async function started(c: Client): Promise<string> {
    const result = await start(c);
    expect(result.isError, textOf(result)).toBeFalsy();
    return (result.structuredContent as { report_id: string }).report_id;
  }

  // Asks for the report's status until `done` says it has got there, waiting
  // between calls as the model is told to, or gives up after `seconds`.
  async function waitFor(c: Client, reportId: string, done: (s: Status) => boolean, seconds = 40): Promise<Status> {
    const deadline = Date.now() + seconds * 1000;
    for (;;) {
      const result = await status(c, { report_id: reportId });
      expect(result.isError, textOf(result)).toBeFalsy();
      const current = result.structuredContent as Status;
      if (done(current)) return current;
      if (Date.now() > deadline) throw new Error(`The report didn't get there in time: ${JSON.stringify(current)}`);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  const built = (s: Status) => s.status !== "running";

  it("a member starts a report and follows it; only an admin approves it, and it is published", async () => {
    // Skip the one-minute pause in this test (the last test keeps it).
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    await workflow.modifyAll(async (m) => {
      await m.disableSleeps();
    });

    const reportId = await started(memberClient);
    const ready = await waitFor(memberClient, reportId, built);
    expect(ready).toMatchObject({ status: "awaiting_approval", year: 2024, started_by_me: true });
    expect(ready.summary).toMatchObject({ orders: 5, revenue: 3000, top_customers: [{ name: "Test Mart" }] });

    // The member can't approve; the admin sees the member's report and can.
    const refused = await approve(memberClient, reportId);
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/^Forbidden \(403\): only company admins can approve sales reports/);
    const seenByAdmin = (await status(adminClient, { report_id: reportId })).structuredContent as Status;
    expect(seenByAdmin).toMatchObject({ status: "awaiting_approval", started_by_me: false });

    const approved = await approve(adminClient, reportId);
    expect(approved.isError, textOf(approved)).toBeFalsy();
    expect(textOf(approved)).toMatch(/^Approved: sales report/);
    const published = await waitFor(adminClient, reportId, (s) => s.status === "published");
    expect(published.approved_by_me).toBe(true);

    // Approving again changes nothing.
    const again = await approve(adminClient, reportId);
    expect(textOf(again)).toMatch(/is already published/);
  });

  it("shows a report only to its starter and the company's admins", async () => {
    const reportId = await started(adminClient);
    const colleague = await connect(await connectMemberOf(admin.orgId));
    const outsider = await connect(await connectNewUser()); // an admin, of another company

    const unknownId = crypto.randomUUID();
    const notFound = async (c: Client, id: string) => textOf(await status(c, { report_id: id })).replaceAll(id, "<id>");
    const expected = await notFound(adminClient, unknownId);
    expect(expected).toMatch(/^You have no report with ID <id>/);
    // A colleague who is only a member, and an admin of another company, get
    // exactly the answer an ID nobody used gets.
    expect(await notFound(colleague, reportId)).toBe(expected);
    expect(await notFound(outsider, reportId)).toBe(expected);
    // And the outsider, an admin, can't approve it either.
    const approveText = async (c: Client, id: string) => textOf(await approve(c, id)).replaceAll(id, "<id>");
    expect(await approveText(outsider, reportId)).toBe(await approveText(adminClient, unknownId));
    // Without an ID, each sees only their own latest report.
    // Step 18: a normal answer, or the app shows "Failed" beside it.
    const none = await status(colleague);
    expect(none.isError ?? false).toBe(false);
    expect(none.structuredContent).toEqual({ started: false });
    expect(textOf(none)).toMatch(/haven't started any sales reports/);
    expect(((await status(adminClient)).structuredContent as Status).report_id).toBe(reportId);
    await waitFor(adminClient, reportId, built);
  });

  it("refuses a period that hasn't started, and a second report while one is being built", async () => {
    const future = await start(memberClient, { from_month: `${new Date().getUTCFullYear() + 2}-01`, to_month: `${new Date().getUTCFullYear() + 2}-12` });
    expect(future.isError).toBe(true);
    expect(textOf(future)).toMatch(/hasn't started yet/);

    // A report this user started a moment ago is still being built (recorded
    // here as generate_sales_report records it), so a second one is refused.
    const user = await connectMemberOf(admin.orgId);
    const userClient = await connect(user);
    const first = crypto.randomUUID();
    await withOwnerDb((db) =>
      db.query(
        `INSERT INTO sales_reports (org_id, report_id, started_by, request_id, year, period_from, period_to)
         VALUES ($1, $2, $3, 'test', 2024, date '2024-01-01', date '2025-01-01')`,
        [
        admin.orgId,
        first,
        user.userId,
      ]),
    );
    const second = await start(userClient);
    expect(second.isError).toBe(true);
    expect(textOf(second)).toContain(`You are already building report ${first}`);

    // An hour later it is still 'running', but it has no run behind it (as if
    // its run died before it could record the failure). It doesn't block the
    // user for ever: the next start asks the engine, closes it as failed and
    // starts a new report.
    await withOwnerDb((db) =>
      db.query("UPDATE sales_reports SET created_at = now() - interval '1 hour' WHERE org_id = $1 AND report_id = $2", [admin.orgId, first]),
    );
    const third = await started(userClient);
    expect(third).not.toBe(first);
    const closed = (await status(userClient, { report_id: first })).structuredContent as Status;
    expect(closed).toMatchObject({ status: "failed", status_reason: "The run stopped before the report was built. Start it again." });
    await waitFor(userClient, third, built);
  });

  it("is not published when the approver is demoted during the pause before publishing", { timeout: 150_000 }, async () => {
    // A second admin approves, with the real one-minute pause in place.
    const approver = await connectMemberOf(admin.orgId);
    const setRole = (role: string) =>
      env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE organizationId = ? AND userId = ?").bind(role, admin.orgId, approver.userId).run();
    await setRole("admin");
    const approverClient = await connect(approver);

    const reportId = await started(memberClient);
    await waitFor(memberClient, reportId, built);
    const approved = await approve(approverClient, reportId);
    expect(approved.isError, textOf(approved)).toBeFalsy(); // an admin when approving...
    await setRole("member"); // ...demoted before the report is published

    const ended = await waitFor(memberClient, reportId, (s) => s.status !== "awaiting_approval", 100);
    expect(ended).toMatchObject({
      status: "refused",
      status_reason: "Stopped: the person who approved it is no longer a company admin.",
      approved_by_me: false,
    });
  });

  // Step 16 (SECURITY.md R2): a second pair of eyes on published figures,
  // unless the company has no second admin.
  it("lets the only admin approve their own report, but not once the company has a second admin", { timeout: 150_000 }, async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    await workflow.modifyAll(async (m) => {
      await m.disableSleeps();
    });
    // A new company, whose creator is its only admin.
    const owner = await connectNewUser();
    await putOnPlan(owner.orgId);
    const ownerClient = await connect(owner);

    const first = await started(ownerClient);
    await waitFor(ownerClient, first, built);
    const own = await approve(ownerClient, first);
    expect(own.isError, textOf(own)).toBeFalsy();
    await waitFor(ownerClient, first, (s) => s.status === "published");

    // A second admin joins: now the starter must ask them.
    const second = await connectMemberOf(owner.orgId, undefined, "admin");
    const secondClient = await connect(second);
    const next = await started(ownerClient);
    await waitFor(ownerClient, next, built);
    const refused = await approve(ownerClient, next);
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("another admin of your company must approve it");
    expect(((await status(ownerClient, { report_id: next })).structuredContent as Status).status).toBe("awaiting_approval");

    const byOther = await approve(secondClient, next);
    expect(byOther.isError, textOf(byOther)).toBeFalsy();
    expect(textOf(byOther)).toMatch(/^Approved: sales report/);
  });
});
