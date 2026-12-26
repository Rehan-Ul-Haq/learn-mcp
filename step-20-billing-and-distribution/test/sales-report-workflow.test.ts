// The sales report Workflow (src/reports/workflow.ts), driven run by run with
// Cloudflare's Workflow test helpers, against your step-20-dev branch.
//
// introspectWorkflowInstance lets a test change how ONE run behaves before it
// starts: skip its sleeps, hand it the approval event at once, make a step
// fail a few times, or make the wait for approval time out. So every path a
// report can take, published, refused, expired or failed, runs in seconds.
// (test/report-tools.test.ts drives the same runs through the tools, the way
// Claude and ChatGPT do.)
//
// It writes, so it works in a throwaway company of its own: 450 orders in
// 2024, enough for three pages (200, 200 and 50), plus a few orders just
// outside the year that a report must leave out. Made as the owner before
// the tests and deleted after them.

import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { APPROVAL_EVENT, type ReportParams } from "../src/reports/params";
import { INSERT_REPORT_SQL, PUBLISH_SQL, SAVE_REPORT_SQL } from "../src/reports/store";
import { periodDates, periodOfYear } from "../src/reports/period";
import type { SalesReport } from "../src/reports/totals";
import { PAGE_SIZE } from "../src/reports/workflow";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { addMember, Browser, signUp } from "./helpers/oauth";

const ORG = `test_report_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const COMPANY = { orgId: ORG, database: "HYPERDRIVE" };
const YEAR = 2024;
const ORDERS_IN_YEAR = 450;

// ---- the throwaway company ---------------------------------------------------

beforeAll(async () => {
  requireConnector();
  await withOwnerDb(async (db) => {
    await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Test Staples')", [ORG]);
    await db.query(
      `INSERT INTO products (org_id, category_id, name, list_price)
       SELECT $1::text, category_id, p.name, p.price
         FROM categories, (VALUES ('Basmati Rice 5kg', 1500.00), ('Cooking Oil 1L', 600.25), ('Green Tea', 300.10)) AS p(name, price)
        WHERE org_id = $1`,
      [ORG],
    );
    await db.query(
      `INSERT INTO customers (org_id, name, email, city) VALUES
         ($1, 'Test Mart', 'buyer@testmart.example', 'Lahore'),
         ($1, 'Bano Store', 'bano@store.example', 'Karachi'),
         ($1, 'Chenab Traders', 'chenab@traders.example', 'Multan')`,
      [ORG],
    );
    // 450 orders spread over 2024, many sharing a date (so the page cursor's
    // tie-break on order_no matters), and a few just outside the year.
    await db.query(
      `INSERT INTO orders (org_id, order_no, customer_id, order_date)
       SELECT $1::text, 'WF-' || lpad(n::text, 5, '0'),
              (SELECT customer_id FROM customers WHERE org_id = $1 ORDER BY customer_id OFFSET n % 3 LIMIT 1),
              date '2024-01-01' + (n * 7 % 366)
         FROM generate_series(1, $2::int) AS n
       UNION ALL
       SELECT $1::text, 'WF-OUT-' || d::text,
              (SELECT customer_id FROM customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1), d
         FROM unnest(ARRAY[date '2023-12-31', date '2025-01-01', date '2025-06-30']) AS d`,
      [ORG, ORDERS_IN_YEAR],
    );
    // Every order buys rice; every other one also buys oil or tea.
    await db.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT o.org_id, o.order_id, p.product_id, (o.order_id % 5) + 1, p.list_price
         FROM orders AS o JOIN products AS p ON p.org_id = o.org_id
        WHERE o.org_id = $1
          AND (p.name = 'Basmati Rice 5kg'
               OR (o.order_id % 2 = 0 AND p.name = CASE WHEN o.order_id % 4 = 0 THEN 'Cooking Oil 1L' ELSE 'Green Tea' END))`,
      [ORG],
    );
  });
  await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
    .bind(ORG, `Report Test ${ORG}`, ORG.replaceAll("_", "-"), new Date().toISOString())
    .run();
}, 120_000);

afterAll(async () => {
  await withOwnerDb(async (db) => {
    for (const table of ["event_outbox", "sales_reports", "orders", "products", "categories", "customers"]) {
      await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [ORG]);
    }
  });
});

// ---- helpers -------------------------------------------------------------------

// A brand-new user with this role in the company.
async function newUser(role: "admin" | "member"): Promise<string> {
  const userId = await signUp(new Browser(), `report-${role}-${crypto.randomUUID()}@example.com`);
  await addMember(ORG, userId, role);
  return userId;
}

const setRole = (userId: string, role: "admin" | "member") =>
  env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE organizationId = ? AND userId = ?").bind(role, ORG, userId).run();
const removeMember = (userId: string) =>
  env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?").bind(ORG, userId).run();

// Records the report the way generate_sales_report does, and returns the params
// its run gets (the tenant envelope, the report ID and the year as a period).
async function newReport(starter: string, year = YEAR): Promise<ReportParams> {
  const reportId = crypto.randomUUID();
  const requestId = `test-${reportId}`;
  const period = periodOfYear(year);
  const dates = periodDates(period);
  await forTenant(COMPANY, (db) => db.query(INSERT_REPORT_SQL, [ORG, reportId, starter, requestId, year, dates.from, dates.to]), {
    write: true,
  });
  return { v: 2, tenant: { orgId: ORG, userId: starter, requestId }, reportId, period, confirmed: true, planRank: 0 };
}

type Row = {
  status: string;
  status_reason: string | null;
  current_step: string | null;
  approved_by: string | null;
  published: boolean;
  order_count: number | null;
  revenue: number | null;
  totals: SalesReport | null;
};
const reportRow = (reportId: string) =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<Row>(
      `SELECT status, status_reason, current_step, approved_by, published_at IS NOT NULL AS published,
              order_count, revenue::float8 AS revenue, totals
         FROM sales_reports WHERE org_id = $1 AND report_id = $2`,
      [ORG, reportId],
    );
    return rows[0];
  });

// The oracle: the year's totals in single GROUP BY queries, written without
// the Workflow's code, so a mistake in paging or merging shows up as a
// difference.
async function oracle(year: number) {
  return withOwnerDb(async (db) => {
    const where = "o.org_id = $1 AND extract(year FROM o.order_date) = $2";
    const join = "FROM orders AS o JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id";
    const total = (
      await db.query<{ orders: number; units: number; revenue: number }>(
        `SELECT count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units, sum(i.quantity * i.unit_price)::float8 AS revenue
           ${join} WHERE ${where}`,
        [ORG, year],
      )
    ).rows[0];
    const months = (
      await db.query<{ name: string; revenue: number }>(
        `SELECT to_char(o.order_date, 'YYYY-MM') AS name, sum(i.quantity * i.unit_price)::float8 AS revenue
           ${join} WHERE ${where} GROUP BY 1 ORDER BY 1`,
        [ORG, year],
      )
    ).rows;
    const customers = (
      await db.query<{ name: string; orders: number; revenue: number }>(
        `SELECT c.name, count(DISTINCT o.order_id)::int AS orders, sum(i.quantity * i.unit_price)::float8 AS revenue
           ${join} JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          WHERE ${where} GROUP BY c.name ORDER BY revenue DESC, c.name`,
        [ORG, year],
      )
    ).rows;
    const products = (
      await db.query<{ name: string; units: number; revenue: number }>(
        `SELECT p.name, sum(i.quantity)::int AS units, sum(i.quantity * i.unit_price)::float8 AS revenue
           ${join} JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
          WHERE ${where} GROUP BY p.name ORDER BY revenue DESC, p.name`,
        [ORG, year],
      )
    ).rows;
    return { total, months, customers, products };
  });
}

// ---- the tests ---------------------------------------------------------------

describe("the sales report Workflow", { timeout: 90_000 }, () => {
  it("reads the year in pages, saves totals that match the oracle, waits for approval and publishes", async () => {
    const starter = await newUser("member");
    const approver = await newUser("admin");
    const params = await newReport(starter);

    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      await m.disableSleeps();
      await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverId: approver, requestId: "test-approval" } });
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ outcome: "published" });

    // Three pages: 200, 200, then the last 50, which says there is no next page.
    // Step 16: each page step returns { ok, page } (it can now stop for a starter who left).
    expect(await run.waitForStepResult({ name: "read orders page 1" })).toMatchObject({ ok: true, page: { orders: PAGE_SIZE } });
    expect(await run.waitForStepResult({ name: "read orders page 2" })).toMatchObject({ ok: true, page: { orders: PAGE_SIZE } });
    expect(await run.waitForStepResult({ name: "read orders page 3" })).toMatchObject({
      ok: true,
      page: { orders: ORDERS_IN_YEAR - 2 * PAGE_SIZE, next: null },
    });

    const row = await reportRow(params.reportId);
    expect(row).toMatchObject({ status: "published", approved_by: approver, published: true, status_reason: null });
    const report = row.totals!;
    const expected = await oracle(YEAR);
    // The year's totals, and only the year's: the orders in 2023 and 2025 are left out.
    expect({ orders: report.orders, units: report.units }).toEqual({ orders: ORDERS_IN_YEAR, units: expected.total.units });
    expect(expected.total.orders).toBe(ORDERS_IN_YEAR);
    expect(report.revenue).toBeCloseTo(expected.total.revenue, 2);
    expect(row.order_count).toBe(ORDERS_IN_YEAR);
    expect(row.revenue).toBeCloseTo(expected.total.revenue, 2);
    // Month by month (all twelve, in order), customer by customer, product by product.
    expect(report.months.map((m) => m.name)).toEqual(Array.from({ length: 12 }, (_, i) => `2024-${String(i + 1).padStart(2, "0")}`));
    for (const month of expected.months) {
      expect(report.months.find((m) => m.name === month.name)?.revenue, month.name).toBeCloseTo(month.revenue, 2);
    }
    expect(report.customers.map((c) => [c.name, c.orders])).toEqual(expected.customers.map((c) => [c.name, c.orders]));
    expect(report.products.map((p) => [p.name, p.units])).toEqual(expected.products.map((p) => [p.name, p.units]));
    expect(report.customer_count).toBe(3);
  });

  it("retries a step that fails, and its guarded writes change nothing when they run again", async () => {
    const starter = await newUser("member");
    const approver = await newUser("admin");
    const params = await newReport(starter, 2025); // two orders: one short page

    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      await m.disableSleeps();
      await m.disableRetryDelays();
      // The database "fails" twice while saving; the third try succeeds.
      await m.mockStepError({ name: "save report" }, new Error("Neon didn't answer"), 2);
      await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverId: approver, requestId: "test-approval" } });
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ outcome: "published" });
    const row = await reportRow(params.reportId);
    expect(row).toMatchObject({ status: "published", order_count: 2 });

    // A step that wrote, then failed before Cloudflare saved its result, runs
    // its write again. Both writes are guarded by the status they expect, so
    // repeating them now changes nothing.
    const again = await forTenant(
      COMPANY,
      async (db) => [
        (await db.query(SAVE_REPORT_SQL, [ORG, params.reportId, JSON.stringify({ tampered: true }), 999, 1])).rowCount,
        (await db.query(PUBLISH_SQL, [ORG, params.reportId, starter])).rowCount,
      ],
      { write: true },
    );
    expect(again).toEqual([0, 0]);
    expect(await reportRow(params.reportId)).toEqual(row);
  });

  it("is refused, not published, when the approver is demoted between approval and publish", async () => {
    const starter = await newUser("member");
    const approver = await newUser("admin");
    const params = await newReport(starter, 2025);

    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      await m.disableSleeps();
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    // The report is built and waiting for approval...
    await run.waitForStepResult({ name: "save report" });
    expect((await reportRow(params.reportId)).status).toBe("awaiting_approval");
    // ...the approver demoted (approve_report would have refused a member, so
    // the approval was given while they were an admin)...
    await setRole(approver, "member");
    // ...then the approval reaches the run.
    await (await env.SALES_REPORT.get(params.reportId)).sendEvent({
      type: APPROVAL_EVENT,
      payload: { approverId: approver, requestId: "test-approval" },
    });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ outcome: "refused", reason: "the person who approved it is no longer a company admin" });
    expect(await reportRow(params.reportId)).toMatchObject({
      status: "refused",
      status_reason: "Stopped: the person who approved it is no longer a company admin.",
      approved_by: null,
      published: false,
    });
  });

  it("is refused when the user who started it has left the company", async () => {
    const starter = await newUser("member");
    const params = await newReport(starter);
    await removeMember(starter);

    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toMatchObject({ outcome: "refused" });
    // It stopped before reading a single order.
    expect(await reportRow(params.reportId)).toMatchObject({
      status: "refused",
      status_reason: "Stopped: the user who started it is no longer a member of the company.",
      totals: null,
    });
  });

  // Step 16 (authority at run time, SECURITY.md R6): leaving AFTER the first
  // check still stops the run before its next read. The first check is
  // mocked as passed, as it was before the starter was removed.
  it("stops before measuring the period when the starter is removed right after the first check", async () => {
    const starter = await newUser("member");
    const params = await newReport(starter);
    await removeMember(starter);

    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      await m.mockStepResult({ name: "check starter" }, { ok: true, tenant: COMPANY });
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toMatchObject({ outcome: "refused" });
    expect(await reportRow(params.reportId)).toMatchObject({
      status: "refused",
      status_reason: "Stopped: the user who started it is no longer a member of the company.",
      totals: null,
    });
  });

  it("reads no page of orders once the starter has been removed mid-run", async () => {
    const starter = await newUser("member");
    const params = await newReport(starter);
    await removeMember(starter);

    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      // Both earlier steps passed while they were still a member.
      await m.mockStepResult({ name: "check starter" }, { ok: true, tenant: COMPANY });
      await m.mockStepResult({ name: "measure period" }, { ok: true, orders: 5 });
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toMatchObject({ outcome: "refused" });
    const row = await reportRow(params.reportId);
    expect(row).toMatchObject({ status: "refused", totals: null });
    // The page step stopped before it noted any progress.
    expect(row.current_step ?? "").not.toMatch(/reading orders/);
  });

  it("expires when nobody approves it in time", async () => {
    const params = await newReport(await newUser("member"), 2025);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      await m.forceEventTimeout({ name: "wait for approval" });
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ outcome: "expired" });
    const row = await reportRow(params.reportId);
    expect(row.status).toBe("expired");
    expect(row.status_reason).toMatch(/^Nobody approved it within 7 days/);
  });

  it("records the failure when a step keeps failing after its retries", async () => {
    const params = await newReport(await newUser("member"), 2025);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await run.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read orders page 1" }, new Error("Neon didn't answer"), 5); // 1 try + 4 retries
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await run.waitForStatus("errored");
    const row = await reportRow(params.reportId);
    expect(row.status).toBe("failed");
    expect(row.status_reason).toMatch(/^The report couldn't be built/);
  });

  it("reads an enterprise company's own database, through the tenant router", async () => {
    // retailer_test lives in its own Neon database (loaded once with
    // `npm run db:seed -- retailer_test HYPERDRIVE_RETAILER`); the tenants
    // table routes it there. The params name only the company: the run finds
    // the database itself, from D1.
    const RETAILER = { orgId: "retailer_test", database: "HYPERDRIVE_RETAILER" };
    requireConnector("HYPERDRIVE_RETAILER");
    await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, 'Retailer Test', 'retailer-test', ?)")
      .bind(RETAILER.orgId, new Date().toISOString())
      .run();
    await env.AUTH_DB.prepare("INSERT OR REPLACE INTO tenants VALUES (?, 'enterprise', ?)").bind(RETAILER.orgId, RETAILER.database).run();
    const starter = await signUp(new Browser(), `report-retailer-${crypto.randomUUID()}@example.com`);
    await addMember(RETAILER.orgId, starter, "member");

    const year = 2026;
    const reportId = crypto.randomUUID();
    const period = periodOfYear(year);
    const dates = periodDates(period);
    const params: ReportParams = {
      v: 2,
      tenant: { orgId: RETAILER.orgId, userId: starter, requestId: `test-${reportId}` },
      reportId,
      period,
      confirmed: true,
      planRank: 0,
    };
    await forTenant(
      RETAILER,
      (db) => db.query(INSERT_REPORT_SQL, [RETAILER.orgId, reportId, starter, params.tenant.requestId, year, dates.from, dates.to]),
      { write: true },
    );

    await using run = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
    await run.modify(async (m) => {
      await m.forceEventTimeout({ name: "wait for approval" }); // built is enough here
    });
    await env.SALES_REPORT.create({ id: reportId, params });
    await run.waitForStatus("complete");

    // The totals are the retailer database's, and the report was saved there.
    const [saved, expected] = await forTenant(RETAILER, async (db) => [
      (await db.query<{ order_count: number }>("SELECT order_count FROM sales_reports WHERE org_id = $1 AND report_id = $2", [RETAILER.orgId, reportId]))
        .rows[0],
      (
        await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND extract(year FROM order_date) = $2", [
          RETAILER.orgId,
          year,
        ])
      ).rows[0].n,
    ]);
    expect(expected).toBeGreaterThan(0);
    expect(saved).toEqual({ order_count: expected });
    // And nothing about it reached the shared database.
    const inShared = await withOwnerDb(async (db) => (await db.query("SELECT 1 FROM sales_reports WHERE report_id = $1", [reportId])).rowCount);
    expect(inShared).toBe(0);
  });

  it("refuses params without the tenant envelope, or for another report", async () => {
    const params = await newReport(await newUser("member"), 2025);
    const { tenant: _dropped, ...noEnvelope } = params;
    for (const [id, bad] of [
      [crypto.randomUUID(), noEnvelope],
      [crypto.randomUUID(), params], // the params name a different report than the run's ID
    ] as const) {
      await using run = await introspectWorkflowInstance(env.SALES_REPORT, id);
      await env.SALES_REPORT.create({ id, params: bad });
      await run.waitForStatus("errored");
      // Stopped at once by the NonRetryableError, with no retries. (The engine
      // reports it in its own words; the run's log has our message.)
      expect((await run.getError()).message).toMatch(/NonRetryableError/);
    }
    // Nothing touched the report the second run's params named.
    expect((await reportRow(params.reportId)).status).toBe("running");
  });
});
