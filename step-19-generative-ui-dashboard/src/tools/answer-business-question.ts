import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { databaseErrorResult, NO_DATA, outsiderFields, textTable } from "../sales/format";
import { DEFAULT_LIMIT, MAX_LIMIT, MAX_ROWS, QUESTION_NAMES, QUESTIONS } from "../sales/questions";
import { needs } from "../auth/scopes";
import { markUntrusted } from "../security/untrusted";

// Answers one of ten named business questions about the caller's company.
//
// The model chooses WHICH question (an enum), and optionally a date range and
// how many rows. It never supplies SQL: each question runs a fixed query from
// src/sales/questions.ts, and the inputs travel as query parameters. The
// company is the first parameter, always taken from the verified token.

const questionList = QUESTION_NAMES.map((name) => `${name}: ${QUESTIONS[name].asks}`).join("; ");

const isoDate = z.iso.date(); // YYYY-MM-DD, a real calendar day

export function registerAnswerBusinessQuestion(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "answer_business_question",
    {
      // Step 16: the token must carry sales:read (src/auth/scopes.ts).
      scopeChallenge: needs.read,
      title: "Answer a sales question",
      description:
        "Answer, in text, one of ten questions about the user's company's sales, from its own orders, customers and products. " +
        `Pick the closest: ${questionList}. ` +
        "Optionally limit it to a date range (from and to, inclusive) and, for ranked questions, how many rows to return. " +
        "It answers in text, with no screen. Use it when the user wants one figure or fact in words, such as the " +
        "average order value, or asks for text only. When there is a list or a comparison to look at (slow products, " +
        "customers who stopped ordering, one-time and repeat customers, revenue by category or city, price changes), " +
        "use show_dashboard, which draws it. For total sales or the number of orders in a period, revenue over time, " +
        "best-selling products or top customers use get_sales_summary, even when the user wants a single figure. " +
        "Amounts are in Pakistani rupees (Rs). If no question fits, say so instead of guessing; this tool can't run " +
        "other queries. For how the data is structured use describe_schema.",
      inputSchema: z.strictObject({
        question: z.enum(QUESTION_NAMES).describe("Which question to answer."),
        from: isoDate.optional().describe("First day to include, as YYYY-MM-DD. Omit to start from the first order."),
        to: isoDate.optional().describe("Last day to include, as YYYY-MM-DD. Omit to go up to the latest order."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .default(DEFAULT_LIMIT)
          .describe(
            `For ranked questions (top_products, slow_products, top_customers, lapsed_customers, price_changes): ` +
              `how many rows, from 1 to ${MAX_LIMIT}. Defaults to ${DEFAULT_LIMIT}. Ignored by the others.`,
          ),
      }),
      outputSchema: z.object({
        question: z.enum(QUESTION_NAMES),
        title: z.string(),
        period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
        rows: z
          .array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])))
          .describe("The answer, one object per row. Dates are YYYY-MM-DD text; amounts are rupees."),
        truncated: z.boolean().describe("True when more rows exist than were returned."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ question, from, to, limit }) => {
      if (from && to && from > to) {
        return {
          isError: true,
          content: [{ type: "text", text: `The date range is backwards: from (${from}) is after to (${to}).` }],
        };
      }

      const { title, ranked, sql } = QUESTIONS[question];
      // Read one row more than we return, to know whether there are more.
      const rowLimit = ranked ? limit : MAX_ROWS;
      try {
        const rows = await forTenant(ctx, async (db) => {
          const result = await db.query<Record<string, string | number | null>>(sql, [
            ctx.orgId, // $1: the company, from the token
            from ?? null, //   $2
            to ?? null, //     $3
            rowLimit + 1, //   $4
          ]);
          return result.rows;
        });

        const truncated = rows.length > rowLimit;
        const shown = rows.slice(0, rowLimit);
        const period = { from: from ?? null, to: to ?? null };
        // average_order_value always returns one row; zero orders means no data.
        const empty = shown.length === 0 || (question === "average_order_value" && shown[0].orders === 0);

        const range = from || to ? ` (${from ?? "start"} to ${to ?? "latest"})` : "";
        const text = empty
          ? `${title}${range}: no matching sales. ${from || to ? "Try a wider date range." : NO_DATA}`
          : `${title}${range}, amounts in Rs:\n\n${textTable(shown)}` +
            (truncated ? `\n\nShowing the first ${rowLimit}; more rows exist.` : "");
        // Step 16: rows naming customers, cities, products or categories carry
        // other people's text, so the result is marked as data.
        return markUntrusted(
          { content: [{ type: "text", text }], structuredContent: { question, title, period, rows: shown, truncated } },
          empty ? [] : outsiderFields(shown),
        );
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}
