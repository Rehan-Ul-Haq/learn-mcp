import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { costOf, takeUsage } from "../billing/gate";
import { forTenant } from "../db/tenant";
import { describePeriod, isLarge, LARGE_REPORT_MONTHS, MAX_MONTHS, monthSchema, monthsIn, type Period, periodDates, periodProblem } from "../reports/period";
import { startReport } from "../reports/start";
import { COUNT_PERIOD_SQL } from "../reports/store";
import { databaseErrorResult } from "../sales/format";
import { TIME_ZONE, todayIn } from "../sales/place-order";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import { clientSupportsTasks } from "../tasks/extension";
import { POLL_INTERVAL_MS, TASK_TTL_MS, type TaskObject } from "../tasks/report-task";
import type { TenantContext } from "../tenant/context";
import { TASK_STATUS_URI } from "../widgets/uris";
import { appToolScope, needs } from "../auth/scopes";
import { confirmAction, confirmationArgument } from "../security/confirm";

// Step 14: a sales report for any period of up to 24 months, as an MCP task.
//
// To a client that declared the Tasks extension on this request (Claude, as
// the Tasks extension rolls out), the tool answers at once with a task handle
// (resultType "task"): the report's ID, which is also its Workflow run's ID.
// The client follows it with tasks/get (src/tasks/extension.ts) and gets the
// saved report as the task's result. A report longer than 12 months pauses
// the task (input_required) with a form asking the user to confirm its size.
//
// To any other client (ChatGPT, for now) it MUST NOT answer with a task (the
// spec), so it answers with the report ID, to follow
// with get_report_status. There is no form then, so a report longer than 12
// months uses the plain two-call fallback: the first call states the size and
// starts nothing; the model asks the user, and calls again with
// confirm_large_report: true.
//
// The report is built by the SalesReportWorkflow, started by
// src/reports/start.ts: one report at a time, the row first, then the run.
//
// Step 17: this is the only tool that starts a report. A calendar year is
// January to December (or to this month), so start_sales_report was removed.

export function registerGenerateSalesReport(server: McpServer, ctx: TenantContext): void {
  // registerAppTool: the SDK's registerTool plus the widget link (see
  // list_orders). The TaskStatus widget shows the report's progress, then the
  // finished report.
  registerAppTool(
    server,
    "generate_sales_report",
    {
      // Step 16: the token must carry sales:write (src/auth/scopes.ts).
      ...appToolScope(needs.write),
      title: "Generate a sales report for a period",
      description:
        `Build the user's company's sales report for a period of 1 to ${MAX_MONTHS} months, in the background: totals by ` +
        "month, and the top products and customers by revenue. Use this when the user asks for a sales report to be made, " +
        "such as a half-year or year-end report for an admin to approve; to look at figures now, use show_dashboard. " +
        "from_month and to_month are both included, written YYYY-MM (for the last 18 months ending December 2026: " +
        "from_month 2025-07, to_month 2026-12). For a calendar year, give January to December, or to the current month " +
        "if the year isn't over. If your app supports " +
        "MCP tasks this returns a task that you can follow until the report is ready; a report longer than " +
        `${LARGE_REPORT_MONTHS} months asks the user to confirm its size first, through the task. Otherwise it returns ` +
        "a report ID to check with get_report_status. Once built, a company admin approves it with approve_report. " +
        "A user can build one report at a time. Each month it covers counts toward the company's monthly plan; one that uses " +
        "a large share of it asks the user to confirm first, in a form, or with a token to send back as `confirmation`. " +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({
        from_month: monthSchema.describe("The first month of the report, YYYY-MM, such as 2025-07."),
        to_month: monthSchema.describe("The last month of the report (included), YYYY-MM, such as 2026-12. Not after the current month."),
        confirm_large_report: z
          .boolean()
          .optional()
          .describe(
            `Only when your app does NOT support MCP tasks: set true after the user has confirmed a report longer than ` +
              `${LARGE_REPORT_MONTHS} months. With tasks, the user confirms through the task instead, and this is ignored.`,
          ),
        confirmation: confirmationArgument,
      }),
      // No outputSchema: the answer is a task, or a plain result, depending on
      // the client. (The SDK would demand structuredContent on a task.)
      // It adds a report and changes nothing that exists: not destructive.
      // Not idempotent: each call starts a new report.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
    },
    async ({ from_month, to_month, confirm_large_report, confirmation }, extra) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;

      const period: Period = { from: from_month, to: to_month };
      const wrong = periodProblem(period, todayIn(TIME_ZONE).slice(0, 7));
      if (wrong) return problem(wrong);

      const asTask = clientSupportsTasks(extra);
      const months = monthsIn(period);

      // Step 20: what it would use of the plan. Too much: refused, before
      // anyone is asked. A large share: the person confirms it, seeing the
      // share. That covers the size question below too, so nobody is asked twice.
      const cost = await costOf(ctx, "report_months", months);
      if (!cost.ok) return cost.result;
      if (cost.large) {
        const args = { from_month, to_month, ...(confirm_large_report === undefined ? {} : { confirm_large_report }) };
        const action = `Build a sales report for ${describePeriod(period)}. ${cost.text}`;
        const confirmed = await confirmAction(ctx, { tool: "generate_sales_report", args, action, typeThis: "REPORT" }, extra, confirmation);
        // An input_required result isn't a CallToolResult, but the SDK passes it through.
        if (!confirmed.confirmed) return confirmed.result as CallToolResult;
      }
      const large = isLarge(period) && !cost.large;

      // The two-call fallback: a long report, a client with no task to ask
      // through, and no confirmation yet. Say the size, start nothing.
      if (large && !asTask && confirm_large_report !== true) {
        let orders: number;
        try {
          const dates = periodDates(period);
          orders = await forTenant(
            ctx,
            async (db) => (await db.query<{ orders: number }>(COUNT_PERIOD_SQL, [ctx.orgId, dates.from, dates.to])).rows[0]?.orders ?? 0,
          );
        } catch (error) {
          return databaseErrorResult(error);
        }
        return {
          content: [
            {
              type: "text",
              text:
                `This report would cover ${describePeriod(period)}, ${orders} orders: more than a year of sales. Nothing was ` +
                "started. Ask the user to confirm they want a report this size; if they do, call generate_sales_report " +
                "again with the same months and confirm_large_report: true.",
            },
          ],
          structuredContent: { needs_confirmation: true, months, orders },
        };
      }

      // With a task, a long report asks through the task (the run waits for
      // the answer); without one, the user has just confirmed it.
      // Step 20: the months are taken now, and given back if it doesn't start.
      const taken = await takeUsage(ctx, { report_months: months });
      if (!taken.ok) return taken.result;
      const started = await startReport(ctx, { period, confirmed: !large || !asTask, planRank: taken.plan.rank });
      if (!started.ok) {
        await taken.giveBack();
        return started.result;
      }
      const { reportId, createdAt } = started;

      const summary =
        `Sales report ${reportId} for ${describePeriod(period)} has started. It is built in the background, usually ` +
        "within a minute or two" +
        (large && asTask ? ", after the user confirms its size" : "") +
        ". Once built, a company admin approves it with approve_report.";

      if (asTask) {
        // The task handle. The row exists already (startReport wrote it
        // first), so tasks/get answers for it straight away, as the spec
        // requires before a task is returned.
        const task: TaskObject = {
          taskId: reportId,
          status: "working",
          statusMessage: "Starting: counting the period's orders.",
          createdAt,
          lastUpdatedAt: createdAt,
          ttlMs: TASK_TTL_MS,
          pollIntervalMs: POLL_INTERVAL_MS,
        };
        // A task result isn't a CallToolResult, which is all the SDK's tool
        // type allows; the SDK passes it through on tools/call (its
        // "resultType" may be "task"). Text content rides along for clients
        // and logs that read only content.
        // structuredContent too, so a host that shows the widget with the
        // handle (rather than with the finished result) lets it follow the
        // report.
        return {
          resultType: "task",
          ...task,
          content: [{ type: "text", text: `${summary} Task ID: ${reportId}.` }],
          structuredContent: { report_id: reportId, from_month, to_month, status: "running" },
        } as unknown as CallToolResult;
      }

      return {
        content: [{ type: "text", text: `${summary} Check on it with get_report_status (report_id ${reportId}).` }],
        structuredContent: { report_id: reportId, from_month, to_month, status: "running" },
      };
    },
  );
}

function problem(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: `${message} No report was started.` }] };
}
