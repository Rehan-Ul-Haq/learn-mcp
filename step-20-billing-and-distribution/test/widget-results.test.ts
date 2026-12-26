// The four widget tools' real results, read the way the widgets read them
// (step 17, gap C): through parseResult and the shared schemas, for a company
// with a year of sales and for one with nothing yet, against your step-20-dev
// branch. A result the widget can't read shows an error box instead of a
// chart, and no other test would notice.

import type { Client } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { RESULT_BUDGET, resultSize } from "../src/widgets/budget";
import { listOrdersOutput, orderFormOutput, reportStartedOutput, reportStatusView, salesSummaryOutput, SUMMARY_GROUPS } from "../src/widgets/contracts";
import { parseResult, resultText, type ToolResult } from "../widgets/shared/result";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { connectMemberOf, connectNewUser, type Connection, mcpClient } from "./helpers/oauth";
import { putOnPlan } from "./helpers/plan";

describe("what the widgets receive", { timeout: 60_000 }, () => {
  let busy: Client; // Indus Traders, a demo company with sales
  let empty: Client; // a new company with none
  let newcomer: Connection;

  beforeAll(async () => {
    requireConnector();
    newcomer = await connectNewUser();
    await putOnPlan(newcomer.orgId);
    // The demo company's sales are in Neon; the test's own D1 needs its name too.
    await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('demo_indus_traders', 'Indus Traders', 'indus-traders', ?)")
      .bind(new Date().toISOString())
      .run();
    busy = await mcpClient((await connectMemberOf("demo_indus_traders")).accessToken);
    empty = await mcpClient(newcomer.accessToken);
  }, 60_000);

  afterAll(async () => {
    await Promise.all([busy, empty].map((client) => client?.close()));
    if (newcomer) await withOwnerDb((db) => db.query("DELETE FROM sales_reports WHERE org_id = $1", [newcomer.orgId]));
  });

  // Calls the tool, and reads its result as its widget would.
  async function read<T>(client: Client, schema: z.ZodType<T>, name: string, args: Record<string, unknown>): Promise<T> {
    const result = (await client.callTool({ name, arguments: args })) as ToolResult;
    const parsed = parseResult(schema, result);
    if (!parsed.ok) throw new Error(`${name}: ${parsed.message}`);
    expect(resultSize(resultText(result), result.structuredContent), `${name}'s size`).toBeLessThanOrEqual(RESULT_BUDGET);
    return parsed.data;
  }

  it("the orders table reads list_orders, at its largest page and with no orders", async () => {
    expect((await read(busy, listOrdersOutput, "list_orders", { limit: 50 })).orders).toHaveLength(50);
    expect(await read(empty, listOrdersOutput, "list_orders", {})).toEqual({ orders: [], next_cursor: null });
  });

  it.each(SUMMARY_GROUPS)("the sales chart reads get_sales_summary by %s, with and without sales", async (group_by) => {
    expect((await read(busy, salesSummaryOutput, "get_sales_summary", { group_by })).rows.length).toBeGreaterThan(0);
    const none = await read(empty, salesSummaryOutput, "get_sales_summary", { group_by });
    expect(none).toMatchObject({ rows: [], totals: { orders: 0 } });
  });

  it("the order form reads open_order_form, with a catalogue and without one", async () => {
    const form = await read(busy, orderFormOutput, "open_order_form", {});
    expect(form.customers.length).toBeGreaterThan(0);
    expect(form.products.length).toBeGreaterThan(0);
    expect(await read(empty, orderFormOutput, "open_order_form", {})).toMatchObject({ customers: [], products: [] });
  });

  it("the task status widget reads a report that has just started, then follows it", async () => {
    const started = await read(empty, reportStartedOutput, "generate_sales_report", { from_month: "2024-01", to_month: "2024-03" });
    const status = await read(empty, reportStatusView, "get_report_status", { report_id: started.report_id });
    expect(status).toMatchObject({ report_id: started.report_id, from_month: "2024-01", to_month: "2024-03" });
  });
});
