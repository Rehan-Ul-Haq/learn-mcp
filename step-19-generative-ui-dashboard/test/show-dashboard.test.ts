// show_dashboard (step 19), called the way Claude or ChatGPT calls it, against
// your step-19-dev branch. The figures are compared with the tools that already
// answer the same questions: the dashboard must never disagree with them.

import type { Client } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { namedPeriod } from "../src/dashboard/period";
import { TIME_ZONE, todayIn } from "../src/sales/place-order";
import { RESULT_BUDGET, resultSize } from "../src/widgets/budget";
import { CHART_SHOWS, type DashboardOutput, dashboardOutput, type DashboardPart, type DashboardView, REPORT_SHOWS, TABLE_SHOWS } from "../src/widgets/contracts";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";

const INDUS = "demo_indus_traders";
const OCTOBER = { period: "custom", from: "2026-10-01", to: "2026-10-31" };
const YEAR = { period: "custom", from: "2026-01-01", to: "2026-11-30" };

type Result = Awaited<ReturnType<Client["callTool"]>>;
const textOf = (result: Result) => (result.content as { text: string }[]).map((block) => block.text).join("\n");

describe("show_dashboard", { timeout: 60_000 }, () => {
  let indus: Client;
  let colleague: Client; // the same company, another person
  let empty: Client;

  beforeAll(async () => {
    requireConnector();
    await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, 'Indus Traders', 'indus-traders', ?)")
      .bind(INDUS, new Date().toISOString())
      .run();
    [indus, colleague, empty] = await Promise.all([
      connectMemberOf(INDUS).then((user) => mcpClient(user.accessToken)),
      connectMemberOf(INDUS).then((user) => mcpClient(user.accessToken)),
      connectNewUser().then((user) => mcpClient(user.accessToken)),
    ]);
  }, 60_000);
  afterAll(async () => {
    await Promise.all([indus, colleague, empty].map((client) => client?.close()));
  });

  const ask = (client: Client, args: Record<string, unknown>) => client.callTool({ name: "show_dashboard", arguments: args });
  async function show(client: Client, args: Record<string, unknown>): Promise<DashboardOutput> {
    const result = await ask(client, args);
    expect(result.isError, textOf(result)).toBeFalsy();
    expect(resultSize(textOf(result), result.structuredContent)).toBeLessThan(RESULT_BUDGET);
    return dashboardOutput.parse(result.structuredContent);
  }
  const data = async <T>(name: string, args: Record<string, unknown>) => (await indus.callTool({ name, arguments: args })).structuredContent as T;
  const view = <T extends DashboardView["type"]>(dashboard: DashboardOutput, type: T, i = 0) => {
    const part = dashboard.parts[i];
    expect(part.type).toBe(type);
    return part as Extract<DashboardView, { type: T }>;
  };

  it("draws an overview whose figures are get_sales_summary's", async () => {
    const dashboard = await show(indus, { ...OCTOBER, parts: [{ type: "kpi" }, { type: "chart", show: "trend" }, { type: "chart", show: "product", limit: 3 }] });
    expect(dashboard.period).toEqual({ name: "custom", from: "2026-10-01", to: "2026-10-31" });

    const range = { from: "2026-10-01", to: "2026-10-31" };
    type Summary = { totals: { orders: number; revenue: number; average_order_value: number }; rows: Record<string, unknown>[] };
    const products = await data<Summary>("get_sales_summary", { group_by: "product", limit: 3, ...range });
    const september = await data<Summary>("get_sales_summary", { group_by: "month", from: "2026-09-01", to: "2026-09-30" });
    const figures = Object.fromEntries(view(dashboard, "kpi").figures.map((f) => [f.label, f]));
    expect(figures.Revenue.value).toBe(products.totals.revenue);
    expect(figures.Orders.value).toBe(products.totals.orders);
    expect(figures["Average order"].value).toBe(products.totals.average_order_value);
    const change = Math.round((1000 * (products.totals.revenue - september.totals.revenue)) / september.totals.revenue) / 10;
    expect(figures.Revenue.detail).toBe(`${change > 0 ? "up" : "down"} ${Math.abs(change)}% on the period before`);

    const months = await data<Summary>("get_sales_summary", { group_by: "month", from: "2026-05-01", to: "2026-10-31" });
    const trend = view(dashboard, "chart", 1).points;
    expect(trend.map((p) => [p.label, p.value])).toEqual(months.rows.map((row) => [row.month, row.revenue]));
    expect(trend.filter((p) => !p.context).map((p) => p.label)).toEqual(["2026-10"]);
    expect(view(dashboard, "chart", 2).points).toEqual(products.rows.map((row) => ({ label: row.product, value: row.revenue, share: row.revenue_share_pct })));
  });

  it("forecasts a past quarter by its stated rule, beside what was sold", async () => {
    const dashboard = await show(indus, { period: "custom", from: "2026-07-01", to: "2026-09-30", parts: [{ type: "chart", show: "forecast" }] });
    const rows = (await data<{ rows: { revenue: number }[] }>("get_sales_summary", { group_by: "month", from: "2026-04-01", to: "2026-09-30" })).rows;
    const average = Math.round((100 * (rows[0].revenue + rows[1].revenue + rows[2].revenue)) / 3) / 100;
    const chart = view(dashboard, "chart");
    expect(chart.points.map((p) => p.projected)).toEqual([average, average, average]);
    expect(chart.points.map((p) => p.value)).toEqual(rows.slice(3).map((row) => row.revenue));
    expect(chart.note).toContain("Simple projection");
    expect(chart.note).toContain("ignores seasons");
  });

  it.each([
    ["table", "slow_products", "product"], ["table", "price_changes", "product"], ["table", "repeat_customers", "segment"],
  ] as const)("shows the same rows for %s %s as answer_business_question", async (type, name, key) => {
    const dashboard = await show(indus, { ...YEAR, parts: [{ type, show: name, limit: 10 }] });
    const answer = await data<{ rows: Record<string, unknown>[] }>("answer_business_question", { question: name, from: YEAR.from, to: YEAR.to, limit: 10 });
    const table = view(dashboard, "table");
    expect(table.rows.map((row) => row[key])).toEqual(answer.rows.map((row) => row[key]));
    // Nothing leaves the server that isn't on the screen.
    for (const row of table.rows) expect(Object.keys(row).sort()).toEqual(table.columns.map((column) => column.key).sort());
  });

  it("finds quiet customers from every order so far, even for one month", async () => {
    const dashboard = await show(indus, { period: "custom", from: "2026-11-01", to: "2026-11-30", parts: [{ type: "table", show: "lapsed_customers", limit: 10 }] });
    const answer = await data<{ rows: { customer: string }[] }>("answer_business_question", { question: "lapsed_customers", to: "2026-11-30", limit: 10 });
    expect(answer.rows.length).toBeGreaterThan(0); // the demo company has some
    expect(view(dashboard, "table").rows.map((row) => row.customer)).toEqual(answer.rows.map((row) => row.customer));
  });

  it("splits revenue by city and category into the whole", async () => {
    const dashboard = await show(indus, { ...OCTOBER, parts: [{ type: "chart", show: "city", limit: 10 }, { type: "chart", show: "category", limit: 10 }] });
    for (const i of [0, 1]) {
      const chart = view(dashboard, "chart", i);
      expect(chart.note, "every group is shown").toBeUndefined();
      expect(chart.points.reduce((sum, p) => sum + (p.share ?? 0), 0)).toBeCloseTo(100, 0);
    }
  });

  it("works out a named period's dates itself", async () => {
    const { period } = await show(indus, { period: "last_quarter", parts: [{ type: "kpi" }] });
    const { from, to } = namedPeriod("last_quarter", todayIn(TIME_ZONE));
    expect(period).toEqual({ name: "last_quarter", from, to });
  });

  it("shows an import and a draft together with no period, and each only to the person who made it", async () => {
    const parts: DashboardPart[] = [{ type: "report", show: "import" }, { type: "table", show: "draft" }];
    await indus.callTool({ name: "add_to_draft", arguments: { customer: "Lahore Tikka House", items: [{ product: "Canola Oil 5L", quantity: 7 }] } });
    const mine = await show(indus, { parts });
    expect(mine.period).toBeNull();
    expect(view(mine, "table", 1)).toMatchObject({ rows: [{ product: "Canola Oil 5L", quantity: 7 }] });
    expect(view(mine, "table", 1).note).toContain("Lahore Tikka House");
    expect(view(mine, "report")).toMatchObject({ empty: "You haven't imported any orders yet." });

    const theirs = await ask(colleague, { parts });
    expect(JSON.stringify(theirs)).not.toMatch(/Canola|Tikka/);
    expect(textOf(theirs)).toContain("No products in your draft.");
  });

  it("has something to say in every part for a company with nothing yet", async () => {
    const all: DashboardPart[] = [
      { type: "kpi" },
      ...CHART_SHOWS.map((name) => ({ type: "chart" as const, show: name })),
      ...TABLE_SHOWS.map((name) => ({ type: "table" as const, show: name })),
      ...REPORT_SHOWS.map((name) => ({ type: "report" as const, show: name })),
    ];
    for (let i = 0; i < all.length; i += 5) {
      const { parts } = await show(empty, { period: "last_month", parts: all.slice(i, i + 5) });
      for (const part of parts) {
        expect(part.empty, part.title).toBeTruthy();
        const shown = part.type === "chart" ? part.points : part.type === "table" ? part.rows : (part.figures ?? []);
        expect(shown, part.title).toEqual([]);
      }
    }
  });

  it("measures whole months against the target, and compares only with a period the records cover", async () => {
    // A company of its own: its first order on 15 October, another on 20
    // November, Rs 500 each, and a target of Rs 1,000 a month.
    const owner = await connectNewUser();
    const org = owner.orgId;
    const client = await mcpClient(owner.accessToken);
    try {
      await withOwnerDb(async (db) => {
        await db.query("INSERT INTO company_playbook (org_id, monthly_target, product_terms, signoff_steps, updated_by) VALUES ($1, 1000, '', '{}', 'test')", [org]);
        await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Test')", [org]);
        await db.query("INSERT INTO products (org_id, category_id, name, list_price) SELECT org_id, category_id, 'Test Tea', 100 FROM categories WHERE org_id = $1", [org]);
        await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Test Mart', 'mart@example.com', 'Lahore')", [org]);
        await db.query("INSERT INTO orders (org_id, order_no, customer_id, order_date) SELECT org_id, 'T-1', customer_id, date '2026-10-15' FROM customers WHERE org_id = $1", [org]);
        await db.query("INSERT INTO orders (org_id, order_no, customer_id, order_date) SELECT org_id, 'T-2', customer_id, date '2026-11-20' FROM customers WHERE org_id = $1", [org]);
        await db.query(
          "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT o.org_id, o.order_id, p.product_id, 5, 100 FROM orders AS o JOIN products AS p ON p.org_id = o.org_id WHERE o.org_id = $1",
          [org],
        );
      });
      const target = async (from: string, to: string) => view(await show(client, { period: "custom", from, to, parts: [{ type: "kpi" }] }), "kpi").figures.find((f) => f.label === "Target");
      expect(await target("2026-10-01", "2026-10-31")).toMatchObject({ value: 1000, detail: "50% reached" });
      expect(await target("2026-09-01", "2026-10-31")).toMatchObject({ value: 2000, detail: "25% reached" });
      expect(await target("2026-10-10", "2026-10-20")).toBeUndefined();

      const headline = async (from: string, to: string) => view(await show(client, { period: "custom", from, to, parts: [{ type: "kpi" }] }), "kpi");
      // October's records start on the 15th, so November has no fair comparison.
      const november = await headline("2026-11-01", "2026-11-30");
      expect(november.figures.find((f) => f.label === "Revenue")).toMatchObject({ value: 500 });
      expect(JSON.stringify(november.figures)).not.toContain("the period before");
      expect(november.note).toBe("No comparison with the period before: your records don't cover all of 2026-10-01 to 2026-10-31.");
      // Nineteen days, so the period before starts on the day of the first order.
      const covered = await headline("2026-11-03", "2026-11-21");
      expect(covered.note).toBe("Compared with 2026-10-15 to 2026-11-02.");
      expect(covered.figures.find((f) => f.label === "Revenue")?.detail).toBe("same as the period before");
    } finally {
      await client.close();
      await withOwnerDb(async (db) => {
        for (const table of ["order_items", "orders", "customers", "products", "categories", "company_playbook"]) await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [org]);
      });
    }
  });

  it("explains what to fix when the period is missing, mixed up or backwards", async () => {
    const problem = async (args: Record<string, unknown>) => {
      const result = await ask(indus, args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
      return textOf(result);
    };
    expect(await problem({ parts: [{ type: "kpi" }] })).toContain("Say which period: kpi shows sales");
    expect(await problem({ period: "custom", from: "2026-10-01", parts: [{ type: "kpi" }] })).toContain("both from and to");
    expect(await problem({ period: "custom", from: "2026-10-31", to: "2026-10-01", parts: [{ type: "kpi" }] })).toContain("backwards");
    expect(await problem({ period: "last_month", from: "2026-10-01", parts: [{ type: "kpi" }] })).toContain("has its own dates");
    expect(await problem({ period: "custom", from: "2025-01-01", to: "2026-11-30", parts: [{ type: "chart", show: "forecast" }] })).toContain("at most 12 months");
  });

  it("refuses parts that aren't approved: page code, made-up figures, a form, twins, or too many", async () => {
    for (const parts of [
      [], [{ type: "html", html: "<script>alert(1)</script>" }], [{ type: "form" }], [{ type: "kpi", figures: [{ label: "Revenue", value: 1 }] }],
      [{ type: "kpi" }, { type: "kpi" }], [...CHART_SHOWS].map((name) => ({ type: "chart", show: name })), [{ type: "table", show: "orders", org_id: "demo_margalla_supplies" }],
    ]) {
      const refused = await ask(indus, { period: "last_month", parts }).then((result) => result.isError === true, () => true);
      expect(refused, JSON.stringify(parts)).toBe(true);
    }
  });
});
