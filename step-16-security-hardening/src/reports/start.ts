// Starting a sales report, shared by start_sales_report (step 13, a calendar
// year) and generate_sales_report (step 14, a period, as an MCP task). Moved
// here from start-sales-report.ts so both tools start reports the same way.
//
// In order, so nothing is changed for a refused call:
//   1. at most one report being built per user (waiting for a size
//      confirmation counts as being built);
//   2. record the report in Neon, so its status (and its task) exists before
//      any step runs;
//   3. start the Workflow run, whose ID is the report's ID (and the task's
//      ID), with the tenant envelope from the verified token as its params.
// The tools check the write limit and the period before they call this.

import { env } from "cloudflare:workers";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { DatabaseError } from "../db/client";
import { forTenant } from "../db/tenant";
import { databaseErrorResult } from "../sales/format";
import type { TenantContext } from "../tenant/context";
import { errorForLog } from "../security/log";
import type { ReportParams } from "./params";
import { type Period, periodDates } from "./period";
import { runHasStopped } from "./run";
import { END_REPORT_SQL, INSERT_REPORT_SQL, RUNNING_REPORT_SQL } from "./store";

// How long a report may stay 'running' before the engine is asked whether
// its run has stopped. Far longer than a report takes to build. (A report
// waiting for a size confirmation isn't overdue: it waits up to 24 hours.)
const OVERDUE = "15 minutes";

export type Started = { ok: true; reportId: string; requestId: string; createdAt: string } | { ok: false; result: CallToolResult };

export async function startReport(
  ctx: TenantContext,
  report: { period: Period; year: number | null; confirmed: boolean },
): Promise<Started> {
  const reportId = crypto.randomUUID();
  const requestId = crypto.randomUUID();
  const dates = periodDates(report.period);
  let createdAt: string;
  try {
    // 1. One report at a time. A report left 'running' by a run that has
    // stopped (its last failure couldn't be recorded) is closed here, so it
    // can't block the user for ever. Only one started more than OVERDUE ago
    // is worth asking the Workflow engine about.
    const running = await forTenant(
      ctx,
      async (db) =>
        (await db.query<{ report_id: string; status: string; overdue: boolean }>(RUNNING_REPORT_SQL, [ctx.orgId, ctx.userId, OVERDUE]))
          .rows[0],
    );
    if (running) {
      if (running.status !== "running" || !running.overdue || !(await runHasStopped(running.report_id))) {
        const waiting = running.status === "awaiting_confirmation" ? ", which is waiting for you to confirm its size" : "";
        return problem(
          `You are already building report ${running.report_id}${waiting}. Check it with get_report_status, and start ` +
            "another once it has been built (or cancel it).",
        );
      }
      await forTenant(
        ctx,
        (db) =>
          db.query(END_REPORT_SQL, [ctx.orgId, running.report_id, "failed", "The run stopped before the report was built. Start it again.", ["running"]]),
        { write: true },
      );
    }

    // 2. Record the report before the run exists.
    createdAt = await forTenant(
      ctx,
      async (db) =>
        (
          await db.query<{ created_at: string }>(INSERT_REPORT_SQL, [
            ctx.orgId,
            reportId,
            ctx.userId,
            requestId,
            report.year,
            dates.from,
            dates.to,
          ])
        ).rows[0].created_at,
      { write: true },
    );
  } catch (error) {
    // 23505: the unique index sales_reports_one_running. A second call raced
    // this one and won.
    if (error instanceof DatabaseError && error.code === "23505") {
      return problem("You are already building a report. Check it with get_report_status.");
    }
    return { ok: false, result: databaseErrorResult(error) };
  }

  // 3. The tenant envelope: the company and user from the verified token, and
  // this call's request ID to follow the run through the logs. No role: the
  // Workflow looks rights up again before it acts.
  const params: ReportParams = {
    v: 2,
    tenant: { orgId: ctx.orgId, userId: ctx.userId, requestId },
    reportId,
    period: report.period,
    confirmed: report.confirmed,
  };
  try {
    await env.SALES_REPORT.create({ id: reportId, params });
  } catch (error) {
    console.error("report.start_failed", { reportId, requestId, ...errorForLog(error) });
    await forTenant(
      ctx,
      (db) => db.query(END_REPORT_SQL, [ctx.orgId, reportId, "failed", "The report couldn't be started. Try again in a minute.", ["running"]]),
      { write: true },
    ).catch(() => {});
    return problem("The report couldn't be started. Try again in a minute.");
  }

  console.log("report.queued", { reportId, requestId, from: report.period.from, to: report.period.to });
  return { ok: true, reportId, requestId, createdAt };
}

export function problem(message: string): { ok: false; result: CallToolResult } {
  return { ok: false, result: { isError: true, content: [{ type: "text", text: `${message} No report was started.` }] } };
}
