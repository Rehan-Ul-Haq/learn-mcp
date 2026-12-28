import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needs } from "../auth/scopes";
import { forTenant } from "../db/tenant";
import { COLUMNS, LIST_KINDS, MAX_CSV_LENGTH, MAX_ROWS } from "../inventory/csv";
import { applyImport, type ImportSummary, planImport } from "../inventory/import";
import { databaseErrorResult, problemResult } from "../results";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";
import type { TenantContext } from "../tenant/context";
import { MANAGERS_ONLY, refuseUnlessManager } from "./manager-only";

const WORDS = { products: "products", supplier_prices: "supplier prices", stock_count: "stock counts" } as const;

export function registerImportList(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "import_list",
    {
      scopeChallenge: needs.admin,
      title: "Import a list",
      description:
        `Save a list from a spreadsheet, at most ${MAX_ROWS} rows at a time, as CSV with a header row:\n` +
        `- products (${COLUMNS.products.join(",")}): adds new codes and replaces the details of existing ones.\n` +
        `- supplier_prices (${COLUMNS.supplier_prices.join(",")}): suppliers and products must exist already.\n` +
        `- stock_count (${COLUMNS.stock_count.join(",")}): sets each product's stock to the number counted.\n` +
        "Copy every row exactly as the user gave it: never drop, shorten, correct or invent one. Every row is checked first, and all " +
        `are saved or none. If rows are wrong, the answer names each one. ${MANAGERS_ONLY} ${CONFIRMATION_NOTE}`,
      inputSchema: z.strictObject({
        list: z.enum(LIST_KINDS).describe("What kind of list it is."),
        // Hidden characters are looked for row by row, so the answer can say where.
        csv: z.string().min(1).max(MAX_CSV_LENGTH).describe("The header row and all the rows, comma-separated, one per line."),
        confirmation: confirmationArgument,
      }),
      outputSchema: z.object({
        list: z.enum(LIST_KINDS),
        rows: z.number().int(),
        added: z.number().int(),
        changed: z.number().int(),
        unchanged: z.number().int(),
        total: z.number().describe("The sum of the column total_of names, to compare with the spreadsheet."),
        total_of: z.string(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ list, csv, confirmation }, call) => {
      const refused = refuseUnlessManager(ctx, "import lists");
      if (refused) return refused;
      const answer = (summary: ImportSummary, headline: string): CallToolResult => ({
        content: [{ type: "text", text: `${headline} ${describe(summary)}` }],
        structuredContent: { list, ...summary },
      });
      try {
        const plan = await forTenant(ctx, (db) => planImport(db, ctx.orgId, list, csv));
        if (!plan.ok) return problemResult(plan.problem);
        const { summary } = plan.value;
        if (summary.unchanged === summary.rows) return answer(summary, "Every row is already saved like that, so nothing was changed.");
        const confirmed = await confirmAction(
          ctx,
          {
            tool: "import_list",
            args: { list, csv, summary }, // the numbers shown are confirmed too
            action: `Import a list of ${WORDS[list]}. ${describe(summary)} Compare the row count and the total with your spreadsheet first.`,
            typeThis: "IMPORT",
          },
          call,
          confirmation,
        );
        if (!confirmed.confirmed) return confirmed.result;
        const saved = await forTenant(ctx, (db) => applyImport(db, ctx, { list, csv }), { write: true });
        return saved.ok ? answer(saved.value, `Imported the ${WORDS[list]}.`) : problemResult(saved.problem);
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}

function describe({ rows, added, changed, unchanged, total, total_of }: ImportSummary): string {
  return `${rows} row(s): ${added} new, ${changed} changed, ${unchanged} already the same. Total of the ${total_of}: ${total}.`;
}
