import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity";
import { forTenant } from "../db/tenant";
import { databaseErrorResult, NO_DATA, textTable } from "../sales/format";
import { DEFAULT_LIMIT, MAX_LIMIT, MAX_ROWS, type QuestionName, QUESTIONS } from "../sales/questions";

// Sales totals for the caller's company, grouped by month, product or
// customer, plus the period's overall totals: the answer to "how are we
// doing", in a few rows instead of hundreds of orders.
//
// No new SQL: each grouping is one of answer_business_question's reviewed
// queries (src/sales/questions.ts), which already filter by the company and
// the date range and return small, typed rows. The overall line is the
// average_order_value question. Reusing them means one place to review and
// one place to fix, and the two tools can never disagree about a total.

const GROUPINGS = {
  month: { question: "monthly_revenue", ranked: false },
  product: { question: "top_products", ranked: true },
  customer: { question: "top_customers", ranked: true },
} as const satisfies Record<string, { question: QuestionName; ranked: boolean }>;
const GROUP_NAMES = Object.keys(GROUPINGS) as (keyof typeof GROUPINGS)[];

const isoDate = z.iso.date(); // YYYY-MM-DD, a real calendar day
type Row = Record<string, string | number | null>;

const totalsShape = z.object({
  orders: z.number(),
  revenue: z.number(),
  average_order_value: z.number().nullable(),
  largest_order: z.number().nullable(),
});

export function registerGetSalesSummary(server: McpServer, identity: Identity): void {
  server.registerTool(
    "get_sales_summary",
    {
      title: "Sales summary",
      description:
        "Summarize the user's company's sales for a period: the overall totals (orders, revenue, average and " +
        "largest order) and the revenue grouped by month (oldest first), by product (best-selling first) or by " +
        "customer (biggest first), with each group's share of the revenue. Amounts are in Pakistani rupees (Rs). " +
        "Use this for totals, trends and rankings; use list_orders to see individual orders.",
      inputSchema: z.strictObject({
        group_by: z.enum(GROUP_NAMES).describe("How to group the revenue: month, product or customer."),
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
      outputSchema: z.object({
        group_by: z.enum(GROUP_NAMES),
        period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
        totals: totalsShape.describe("The whole period, every group included."),
        rows: z
          .array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])))
          .describe("One object per group, with revenue_share_pct: its share of the period's revenue."),
        truncated: z.boolean().describe("True when more groups exist than were returned; totals still include them."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
      const params = (rows: number) => [identity.orgId, from ?? null, to ?? null, rows];
      try {
        const { totals, rows } = await forTenant(identity, async (db) => {
          const overall = await db.query<z.infer<typeof totalsShape>>(QUESTIONS.average_order_value.sql, params(1));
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
        return { content: [{ type: "text", text }], structuredContent: { group_by, period, totals, rows: shown, truncated } };
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}
