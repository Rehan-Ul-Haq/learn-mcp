import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { EARLIEST_YEAR } from "../reports/params";
import { periodOfYear } from "../reports/period";
import { startReport } from "../reports/start";
import { TIME_ZONE, todayIn } from "../sales/place-order";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import type { TenantContext } from "../tenant/context";
import { needs } from "../auth/scopes";

// Step 13: starts a year-end sales report in the background. The report is
// built by the SalesReportWorkflow (src/reports/workflow.ts), which can take
// minutes and then waits for an admin's approval, so this tool only records
// the report and starts the run, and answers at once with its ID. The model
// checks on it with get_report_status.
//
// Step 14: generate_sales_report does the same for any period of months, as
// an MCP task. This tool stays, unchanged for the model, as the fallback for
// clients without Tasks support; both start reports through
// src/reports/start.ts. A year is 12 months, so it never needs a size
// confirmation.
//
// Any member may start one (members already read the sales totals). In
// order, so nothing is changed for a refused call: the per-user write limit
// (step 11), the year (not before 2000, not in the future), then
// startReport (one report at a time, record it, start the run).

export function registerStartSalesReport(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "start_sales_report",
    {
      // Step 16: the token must carry sales:write (src/auth/scopes.ts).
      scopeChallenge: needs.write,
      title: "Start a year-end sales report",
      description:
        "Start building the user's company's sales report for one calendar year, in the background: totals by month, " +
        "the top products and the top customers by revenue. Returns a report ID at once; the report takes a minute or " +
        "more to build, so check on it with get_report_status (wait a little between checks). Once built it waits for " +
        "a company admin to approve it with approve_report, then it is published. Leave year out for the current year. " +
        "A user can build one report at a time. " +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({
        year: z
          .number()
          .int()
          .min(EARLIEST_YEAR)
          .max(2100)
          .optional()
          .describe("The calendar year to report on, such as 2025. Omit for the current year."),
      }),
      outputSchema: z.object({
        // Also the ID of the Workflow run that builds the report.
        report_id: z.uuid().describe("The report's ID, which is also its Workflow run ID."),
        year: z.number().int(),
        status: z.literal("running"),
      }),
      // It adds a report and changes nothing that exists: not destructive.
      // Not idempotent: each call starts a new report.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ year }) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;

      const thisYear = Number(todayIn(TIME_ZONE).slice(0, 4));
      const reportYear = year ?? thisYear;
      if (reportYear > thisYear) {
        return problem(`${reportYear} hasn't started yet, so it has no sales. Choose ${thisYear} or an earlier year.`);
      }

      const started = await startReport(ctx, { period: periodOfYear(reportYear), year: reportYear, confirmed: true });
      if (!started.ok) return started.result;
      const reportId = started.reportId;
      return {
        content: [
          {
            type: "text",
            text:
              `Sales report ${reportId} for ${reportYear} has started (that ID is also its run ID). It is being built in the background, usually ` +
              `within a minute or two. Check on it with get_report_status (report_id ${reportId}). Once built, a company ` +
              "admin approves it with approve_report, and it is published a minute later.",
          },
        ],
        structuredContent: { report_id: reportId, year: reportYear, status: "running" as const },
      };
    },
  );
}

function problem(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: `${message} No report was started.` }] };
}
