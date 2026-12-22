import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { ANOMALY_KINDS, COMPARISON_NAMES, COMPARISONS, type ComparisonName, diffRows, type Value } from "../sales/comparisons";
import { databaseErrorResult, NO_DATA, textTable } from "../sales/format";
import { needs } from "../auth/scopes";
import { markUntrusted } from "../security/untrusted";

// Asks the same question of the old spreadsheet (staging.flat_sales) and the
// normalized tables, for the caller's company, and reports where the answers
// differ and which design flaw causes it. The teaching tool of this step:
// it shows normalization's value on the company's own data.
//
// Both queries are fixed (src/sales/comparisons.ts); the model only picks
// which comparison to run.

const MAX_DIFFERENCES = 40;

const comparisonList = COMPARISON_NAMES.map((name) => `${name}: ${COMPARISONS[name].asks}`).join("; ");

const valueSchema = z.union([z.string(), z.number(), z.null()]);

// Step 16: what other people wrote that each comparison shows (its keys and
// values come from the old spreadsheet and the company's tables), named for
// the "data, not instructions" notice. Months and unit counts are figures.
const OUTSIDER_FIELDS: Record<ComparisonName, string[]> = {
  customer_names: ["customer emails", "customer names"],
  customer_cities: ["customer emails", "cities"],
  product_categories: ["product names", "category names"],
  units_by_product: ["product names"],
  monthly_revenue: [],
};

export function registerCompareDesigns(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "compare_designs",
    {
      // Step 16: the token must carry sales:read (src/auth/scopes.ts).
      scopeChallenge: needs.read,
      title: "Compare the spreadsheet with the normalized design",
      description:
        "Run the same question against the company's original sales spreadsheet (staging.flat_sales, one row per " +
        "order line with customer and product details repeated) and against the normalized tables, then report where " +
        "the answers differ and the design flaw that causes each difference (update anomaly, first normal form " +
        `violation, derived data). Comparisons: ${comparisonList}. ` +
        "Use this when the user asks why the data was normalized, what was wrong with the spreadsheet, why a customer " +
        "had two cities or two names, why a product had two categories, or whether normalizing lost any data. " +
        "Each result includes both SQL queries, so you can show how the designs answer differently. " +
        "For ordinary business figures use answer_business_question instead.",
      inputSchema: z.strictObject({
        comparison: z.enum(COMPARISON_NAMES).describe("Which question to ask of both designs."),
      }),
      outputSchema: z.object({
        comparison: z.enum(COMPARISON_NAMES),
        title: z.string(),
        asks: z.string(),
        keyLabel: z.string().describe("What the key column of each difference is (a customer email, a product name, a month)."),
        summary: z.object({
          compared: z.number().int(),
          same: z.number().int(),
          different: z.number().int(),
          onlyInSpreadsheet: z.number().int(),
          onlyInNormalized: z.number().int(),
        }),
        differences: z.array(
          z.object({
            key: z.string(),
            spreadsheet: valueSchema,
            normalized: valueSchema,
            status: z.enum(["different", "only_in_spreadsheet", "only_in_normalized"]),
          }),
        ),
        truncated: z.boolean(),
        anomalies: z.array(z.object({ kind: z.enum(ANOMALY_KINDS), explanation: z.string() })),
        spreadsheetSql: z.string(),
        normalizedSql: z.string(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ comparison }) => {
      const c = COMPARISONS[comparison];
      try {
        const [spreadsheet, normalized] = await forTenant(ctx, async (db) => {
          type Row = { key: string; value: Value };
          // Both queries filter by the company from the token ($1).
          const flat = await db.query<Row>(c.flatSql, [ctx.orgId]);
          const norm = await db.query<Row>(c.normalizedSql, [ctx.orgId]);
          return [flat.rows, norm.rows];
        });

        const { compared, counts, differences } = diffRows(spreadsheet, normalized);
        const shown = differences.slice(0, MAX_DIFFERENCES);
        const summary = {
          compared,
          same: counts.same,
          different: counts.different,
          onlyInSpreadsheet: counts.only_in_spreadsheet,
          onlyInNormalized: counts.only_in_normalized,
        };

        let text: string;
        if (compared === 0) {
          text = `${c.title}: ${NO_DATA}`;
        } else if (differences.length === 0) {
          text = `${c.title}: both designs give the same answer for all ${compared} ${c.keyLabel}(s).`;
        } else {
          text =
            `${c.title}: the designs agree on ${counts.same} of ${compared} ${c.keyLabel}(s) and differ on ${differences.length}.\n\n` +
            textTable(shown.map((d) => ({ [c.keyLabel]: d.key, spreadsheet: d.spreadsheet, normalized: d.normalized, status: d.status }))) +
            (differences.length > shown.length ? `\n\nShowing the first ${shown.length} differences.` : "");
        }
        text += `\n\nWhy:\n${c.anomalies.map((a) => `- ${a.kind}: ${a.explanation}`).join("\n")}`;

        // Step 16: the differences show names, emails and cities other people
        // wrote, so the result is marked as data (the table keeps each on one line).
        return markUntrusted(
          {
            content: [{ type: "text", text }],
            structuredContent: {
              comparison,
              title: c.title,
              asks: c.asks,
              keyLabel: c.keyLabel,
              summary,
              differences: shown,
              truncated: differences.length > shown.length,
              anomalies: c.anomalies,
              spreadsheetSql: c.flatSql.trim(),
              normalizedSql: c.normalizedSql.trim(),
            },
          },
          differences.length > 0 ? OUTSIDER_FIELDS[comparison] : [],
        );
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}
