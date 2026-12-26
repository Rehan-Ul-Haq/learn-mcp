import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { databaseErrorResult, NO_DATA, outsiderFields, textTable } from "../sales/format";
import { DEFAULT_LIMIT, MAX_LIMIT, MAX_ROWS, type QuestionName, QUESTIONS } from "../sales/questions";
import { salesSummaryOutput, type salesTotals, SUMMARY_GROUPS, type SummaryGroup } from "../widgets/contracts";
import { SALES_CHART_URI } from "../widgets/uris";
import { appToolScope, needs } from "../auth/scopes";
import { markUntrusted } from "../security/untrusted";

// Sales totals for the caller's company, grouped by month, product or
// customer, plus the period's overall totals: the answer to "how are we
// doing", in a few rows instead of hundreds of orders.
//
// No new SQL: each grouping is one of answer_business_question's reviewed
// queries (src/sales/questions.ts), which already filter by the company and
// the date range and return small, typed rows. The overall line is the
// average_order_value question. Reusing them means one place to review and
// one place to fix, and the two tools can never disagree about a total.
//
// Step 9: in apps that show screens, the result also appears as the sales
// chart widget (widgets/sales-chart/), whose "by month / product / customer"
// buttons call this same tool through the host. The text answer stays.

const GROUPINGS = {
  month: { question: "monthly_revenue", ranked: false },
  product: { question: "top_products", ranked: true },
  customer: { question: "top_customers", ranked: true },
} as const satisfies Record<SummaryGroup, { question: QuestionName; ranked: boolean }>;

const isoDate = z.iso.date(); // YYYY-MM-DD, a real calendar day
type Row = Record<string, string | number | null>;

export function registerGetSalesSummary(server: McpServer, ctx: TenantContext): void {
  // registerAppTool: the SDK's registerTool plus the widget link (see list_orders).
  registerAppTool(
    server,
    "get_sales_summary",
    {
      // Step 16: the token must carry sales:read (src/auth/scopes.ts).
      ...appToolScope(needs.read),
      title: "Sales summary",
      description:
        "Summarize the user's company's sales for a period: the overall totals (orders, revenue, average and " +
        "largest order) and the revenue grouped by month (oldest first), by product (best-selling first) or by " +
        "customer (biggest first), with each group's share of the revenue. Amounts are in Pakistani rupees (Rs). " +
        "Use this when the user asks for exactly one of these: revenue month by month, best-selling products, top " +
        "customers, or a total (sales or number of orders) for a day, a month or any dates. The answer appears as a " +
        "sales chart with the period's totals, which the user can regroup. Choose month for questions about time, " +
        "product for what sells best, customer for who buys most. Use show_dashboard instead for an open question or " +
        "an overview (\"how did we do last month\"), a forecast, sales by city or category, or a question that needs " +
        "more than one view. Use list_orders to see individual orders, answer_business_question when the question is " +
        "only about the average order value, and open_order_form to enter one.",
      inputSchema: z.strictObject({
        group_by: z.enum(SUMMARY_GROUPS).describe("How to group the revenue: month, product or customer."),
        from: isoDate.optional().describe("First day to include, as YYYY-MM-DD. Omit to start from the first order."),
        to: isoDate.optional().describe("Last day to include, as YYYY-MM-DD. Omit to go up to the latest order."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .default(DEFAULT_LIMIT)
          .describe(
            `For product and customer: how many of the top groups to return, from 1 to ${MAX_LIMIT}. ` +
              `Defaults to ${DEFAULT_LIMIT}. Months are always all returned (up to ${MAX_ROWS}).`,
          ),
      }),
      outputSchema: salesSummaryOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: SALES_CHART_URI } },
    },
    async ({ group_by, from, to, limit }) => {
      if (from && to && from > to) {
        return {
          isError: true,
          content: [{ type: "text", text: `The date range is backwards: from (${from}) is after to (${to}).` }],
        };
      }

      const { question, ranked } = GROUPINGS[group_by];
      const rowLimit = ranked ? limit : MAX_ROWS;
      // Every question takes the same four parameters, in the same order.
      const params = (rows: number) => [ctx.orgId, from ?? null, to ?? null, rows];
      try {
        const { totals, rows } = await forTenant(ctx, async (db) => {
          const overall = await db.query<z.infer<typeof salesTotals>>(QUESTIONS.average_order_value.sql, params(1));
          // One row more than we return, to know whether there are more.
          const grouped = await db.query<Row>(QUESTIONS[question].sql, params(rowLimit + 1));
          return { totals: overall.rows[0], rows: grouped.rows };
        });

        const truncated = rows.length > rowLimit;
        const shown = rows.slice(0, rowLimit).map((row) => ({
          ...row,
          revenue_share_pct: totals.revenue > 0 ? Math.round((1000 * Number(row.revenue)) / totals.revenue) / 10 : 0,
        }));
        const period = { from: from ?? null, to: to ?? null };
        const range = from || to ? ` (${from ?? "start"} to ${to ?? "latest"})` : "";

        if (totals.orders === 0) {
          const text = `No sales${range}. ${from || to ? "Try a wider date range." : NO_DATA}`;
          return { content: [{ type: "text", text }], structuredContent: { group_by, period, totals, rows: [], truncated: false } };
        }
        const text =
          `Sales${range}: ${totals.orders} orders, revenue Rs ${totals.revenue}, average order Rs ` +
          `${totals.average_order_value}, largest order Rs ${totals.largest_order}.\n\n` +
          `${QUESTIONS[question].title}, amounts in Rs:\n\n${textTable(shown)}` +
          (truncated ? `\n\nShowing the top ${rowLimit}; more ${group_by}s exist (the totals above include them).` : "");
        // Step 16: by product or customer, the rows carry names other people
        // wrote, so the result is marked as data; by month it has none.
        return markUntrusted(
          { content: [{ type: "text", text }], structuredContent: { group_by, period, totals, rows: shown, truncated } },
          outsiderFields(shown),
        );
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}
