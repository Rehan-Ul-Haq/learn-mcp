import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { readImport } from "../imports/status";
import { type ImportProblem, PROBLEM_LABELS } from "../imports/store";
import { databaseErrorResult } from "../sales/format";
import type { TenantContext } from "../tenant/context";
import { needs } from "../auth/scopes";
import { markUntrusted, oneLine, quoted } from "../security/untrusted";

// Step 12: how far a bulk import has got. Rows done, rows failed with
// reasons, and whether it has finished. Only the caller's own imports: the
// company comes from the token (row-level security and org_id = $1) and the
// user too (started_by = $2), so a colleague's import or another company's
// gets the same "no import" answer as an ID nobody used.
//
// The answer stays small whatever the import's size: counts, the failed rows
// grouped by kind of problem (at most 13 kinds, migration 0013), and the first
// FAILURES_SHOWN failed rows with their full reasons, so the user can see an
// example of each problem and find the rows in their file.

const FAILURES_SHOWN = 10;
const PROBLEMS = Object.keys(PROBLEM_LABELS) as [ImportProblem, ...ImportProblem[]];

const statusOutput = z.object({
  import_id: z.uuid(),
  status: z.enum(["queued", "refused", "queue_failed"]),
  status_reason: z.string().nullable(),
  started_at: z.string(),
  finished: z.boolean(),
  total_rows: z.number().int(),
  rows_done: z.number().int(),
  rows_failed: z.number().int(),
  rows_pending: z.number().int(),
  orders_created: z.number().int(),
  failed_rows: z.array(z.object({ row: z.number().int(), order_ref: z.string(), reason: z.string() })),
  failure_summary: z.array(z.object({ problem: z.enum(PROBLEMS), label: z.string(), rows: z.number().int() })),
});

// Step 18: "you haven't started any" is a normal answer, not a failure. It was
// sent as an error, so Claude marked the call "Failed" beside a correct reply.
// `started` says which it is; when it is false, no other field is there.
const maybeStatus = statusOutput.partial().extend({ started: z.boolean() });

export function registerGetImportStatus(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "get_import_status",
    {
      // Step 16: the token must carry sales:read (src/auth/scopes.ts).
      scopeChallenge: needs.read,
      title: "Check a bulk import",
      description:
        "Report the progress of one of the user's own bulk order imports (from bulk_import_orders): rows done, " +
        "rows failed with the reason for each, rows still pending, and whether the import has finished. Leave " +
        "import_id out for the user's latest import. If the user also asks about their draft order or sales report, use " +
        "show_dashboard instead, which shows them together on one screen. Imports run in the background, so while rows are pending, " +
        "wait a little before checking again rather than calling in a loop. Row numbers are as a spreadsheet " +
        `shows them (the header is row 1). Failures come counted by kind of problem, plus the first ${FAILURES_SHOWN} ` +
        "failed rows with their full reasons; summarize them for the user rather than listing every row.",
      inputSchema: z.strictObject({
        import_id: z.uuid().optional().describe("The import ID bulk_import_orders returned. Omit for the latest import."),
      }),
      outputSchema: maybeStatus,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ import_id }) => {
      try {
        const found = await forTenant(ctx, (db) => readImport(db, ctx, import_id ?? null, FAILURES_SHOWN));

        if (!found) {
          if (!import_id) {
            const text = "You haven't started any imports yet. Use bulk_import_orders to start one.";
            return { content: [{ type: "text", text }], structuredContent: { started: false } };
          }
          const text = `You have no import with ID ${import_id}. Check the ID bulk_import_orders gave you.`;
          return { isError: true, content: [{ type: "text", text }] };
        }

        const { failures, summary } = found;
        const result = {
          started: true,
          import_id: found.id,
          status: found.status,
          status_reason: found.reason,
          started_at: found.startedAt,
          finished: found.finished,
          total_rows: found.total,
          rows_done: found.done,
          rows_failed: found.failed,
          rows_pending: found.pending,
          orders_created: found.ordersCreated,
          failed_rows: failures,
          failure_summary: summary,
        };

        const lines = [
          `Import ${found.id}: ${found.finished ? "finished" : "still running"}. ` +
            `${found.done} of ${found.total} rows done (${found.ordersCreated} orders created), ` +
            `${found.failed} failed, ${result.rows_pending} pending.`,
        ];
        if (found.reason) lines.push(oneLine(found.reason, 500));
        if (summary.length > 0) {
          lines.push("Failed rows by problem:");
          for (const s of summary) lines.push(`- ${s.label}: ${s.rows} row${s.rows === 1 ? "" : "s"}`);
        }
        if (failures.length > 0) {
          lines.push(found.failed > failures.length ? `The first ${failures.length} failed rows:` : "Failed rows:");
          // Step 16: the order_ref and the reason quote the CSV, which someone
          // else may have written: one line each, the order_ref quoted.
          for (const f of failures) lines.push(`- row ${f.row} (${quoted(f.order_ref)}): ${oneLine(f.reason, 500)}`);
        }
        if (!found.finished) lines.push("Rows are still being processed: check again in a minute.");
        // Marked as data when it shows CSV values (src/security/untrusted.ts).
        return markUntrusted(
          { content: [{ type: "text", text: lines.join("\n") }], structuredContent: result },
          failures.length > 0 ? ["order references", "failure reasons (they quote the CSV file)"] : [],
        );
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}
