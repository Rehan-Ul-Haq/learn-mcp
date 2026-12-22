import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { DatabaseError } from "../db/client";
import { forTenant } from "../db/tenant";
import { EARLIEST_YEAR, type ReportParams } from "../reports/params";
import { END_REPORT_SQL, INSERT_REPORT_SQL, RUNNING_REPORT_SQL } from "../reports/store";
import { databaseErrorResult } from "../sales/format";
import { TIME_ZONE, todayIn } from "../sales/place-order";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import type { TenantContext } from "../tenant/context";

// Step 13: starts a year-end sales report in the background. The report is
// built by the SalesReportWorkflow (src/reports/workflow.ts), which can take
// minutes and then waits for an admin's approval, so this tool only records
// the report and starts the run, and answers at once with its ID. The model
// checks on it with get_report_status.
//
// Any member may start one (members already read the sales totals). In
// order, so nothing is changed for a refused call:
//   0. the per-user write limit (step 11);
//   1. the year: not before 2000, not in the future;
//   2. at most one report being built per user;
//   3. record the report in Neon, so its status exists before any step runs;
//   4. start the Workflow run, whose ID is the report's ID, with the tenant
//      envelope from the verified token as its params.

// The engine's statuses for a run that will never finish the report.
const STOPPED = ["errored", "terminated", "complete", "unknown"];
// How long a report may stay 'running' before the engine is asked whether
// its run has stopped. Far longer than a report takes to build.
const OVERDUE = "15 minutes";

export function registerStartSalesReport(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "start_sales_report",
    {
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

      const reportId = crypto.randomUUID();
      const requestId = crypto.randomUUID();
      try {
        // 2. One report at a time. A report left 'running' by a run that has
        // stopped (its last failure couldn't be recorded) is closed here, so
        // it can't block the user for ever. A report builds in a minute or
        // two, so one started less than OVERDUE ago is simply still running;
        // only an older one is worth asking the Workflow engine about.
        const running = await forTenant(
          ctx,
          async (db) => (await db.query<{ report_id: string; overdue: boolean }>(RUNNING_REPORT_SQL, [ctx.orgId, ctx.userId, OVERDUE])).rows[0],
        );
        if (running) {
          if (!running.overdue || !(await runHasStopped(running.report_id))) {
            return problem(
              `You are already building report ${running.report_id}. Check it with get_report_status, and start another ` +
                "once it has been built.",
            );
          }
          await forTenant(
            ctx,
            (db) =>
              db.query(END_REPORT_SQL, [ctx.orgId, running.report_id, "failed", "The run stopped before the report was built. Start it again.", ["running"]]),
            { write: true },
          );
        }

        // 3. Record the report before the run exists.
        await forTenant(ctx, (db) => db.query(INSERT_REPORT_SQL, [ctx.orgId, reportId, ctx.userId, requestId, reportYear]), { write: true });
      } catch (error) {
        // 23505: the unique index sales_reports_one_running. A second call
        // raced this one and won.
        if (error instanceof DatabaseError && error.code === "23505") {
          return problem("You are already building a report. Check it with get_report_status.");
        }
        return databaseErrorResult(error);
      }

      // 4. The tenant envelope: the company and user from the verified token,
      // and this call's request ID to follow the run through the logs. No
      // role: the Workflow looks rights up again before it acts.
      const params: ReportParams = { v: 1, tenant: { orgId: ctx.orgId, userId: ctx.userId, requestId }, reportId, year: reportYear };
      try {
        await env.SALES_REPORT.create({ id: reportId, params });
      } catch (error) {
        console.error("report.start_failed", { reportId, requestId, error: String(error).slice(0, 200) });
        await forTenant(
          ctx,
          (db) => db.query(END_REPORT_SQL, [ctx.orgId, reportId, "failed", "The report couldn't be started. Try again in a minute.", ["running"]]),
          { write: true },
        ).catch(() => {});
        return problem("The report couldn't be started. Try again in a minute.");
      }

      console.log("report.queued", { reportId, requestId, year: reportYear });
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

// True when the report's Workflow run will never finish it: it errored, was
// terminated, or Cloudflare no longer has it.
async function runHasStopped(reportId: string): Promise<boolean> {
  try {
    const { status } = await (await env.SALES_REPORT.get(reportId)).status();
    return STOPPED.includes(status);
  } catch {
    return true; // no such run (it was never created, or is past its retention)
  }
}

function problem(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: `${message} No report was started.` }] };
}
