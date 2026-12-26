import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { describePeriod, periodFromDates } from "../reports/period";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { APPROVAL_EVENT, type ApprovalEvent, COOLING_OFF } from "../reports/params";
import { NOTE_APPROVAL_SQL, VISIBLE_REPORT_SQL } from "../reports/store";
import { databaseErrorResult } from "../sales/format";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import type { TenantContext } from "../tenant/context";
import { refuseUnlessAdmin } from "./admin-only";
import { needs } from "../auth/scopes";
import { adminCount } from "../auth/members";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";
import { errorForLog } from "../security/log";
import { withSpan } from "../observability/spans";
import { withErrorType } from "../security/outcome";

// Step 13: an admin approves a built sales report. The report's Workflow run
// is waiting for exactly this (step.waitForEvent in src/reports/workflow.ts);
// this tool sends it the approval event, naming the approver from their own
// verified token. The run then pauses for a minute and, right before it
// publishes, checks in D1 that the approver is STILL an admin and the
// starter still a member, so a demotion in that minute stops the report.
//
// Admins only (the role from step 4), and the approver is recorded. Step 16
// adds two rules (SECURITY.md R2): the admin who started a report can't
// approve it while the company has another admin (a second pair of eyes),
// and the approver confirms by typing PUBLISH. In order, so nothing is sent
// for a refused call:
//   0. the per-user write limit;   1. the role check;
//   2. the report must be in the caller's company and waiting for approval
//      (another company's report is "not found", like an unknown ID);
//   3. not the starter, unless they are the company's only admin;
//   4. the person's typed confirmation (src/security/confirm.ts);
//   5. send the event to that report's run, and note it for get_report_status.

export function registerApproveReport(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "approve_report",
    {
      // Step 16: the token must carry company:admin (src/auth/scopes.ts).
      scopeChallenge: needs.admin,
      title: "Approve a sales report",
      description:
        "Approve one of the company's built sales reports (status awaiting_approval, from generate_sales_report), so it " +
        `is published. Admins only. The report is published about ${COOLING_OFF} later, after the server checks that ` +
        "the approver is still an admin and the person who started it is still a member; check with get_report_status. " +
"Approving tells the company the figures are final. The admin who started a report can't approve it while the " +
        "company has another admin; ask another admin instead. " +
        `${CONFIRMATION_NOTE} ` +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({
        report_id: z.uuid().describe("The ID of the report to approve, from generate_sales_report or get_report_status."),
        confirmation: confirmationArgument,
      }),
      outputSchema: z.object({ report_id: z.uuid(), approval_sent: z.literal(true) }),
      // Step 16: destructive, because publishing can't be undone (SECURITY.md
      // R2), so hosts ask before calling it. Idempotent: approving twice
      // publishes it once.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ report_id, confirmation }, call) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      const refused = refuseUnlessAdmin(ctx, "approve sales reports");
      if (refused) return refused;

      let row:
        | { status: string; period_from: string; period_to: string; current_step: string | null; started_by_me: boolean }
        | undefined;
      try {
        row = await forTenant(ctx, async (db) => (await db.query(VISIBLE_REPORT_SQL, [ctx.orgId, report_id, ctx.userId, true])).rows[0]);
      } catch (error) {
        return databaseErrorResult(error);
      }
      if (!row) return problem(`Your company has no report with ID ${report_id}. Check the ID with get_report_status.`);
      if (row.status !== "awaiting_approval") return problem(notWaiting(report_id, row.status));
      if (row.current_step?.startsWith("approved")) {
        return {
          content: [{ type: "text", text: `Report ${report_id} is already approved and will be published shortly. Check with get_report_status.` }],
          structuredContent: { report_id, approval_sent: true as const },
        };
      }

      // Step 16: a second pair of eyes, unless there is no second admin.
      if (row.started_by_me && (await adminCount(ctx.orgId)) > 1) {
        return problem(
          `You started report ${report_id}, so another admin of your company must approve it. Ask one of them to approve it.`,
        );
      }
      const period = describePeriod(periodFromDates(row.period_from, row.period_to));
      const confirmed = await confirmAction(
        ctx,
        {
          tool: "approve_report",
          args: { report_id },
          action: `Publish the sales report for ${period} (report ${report_id}): your company will treat its figures as final. This can't be undone.`,
          typeThis: "PUBLISH",
        },
        call,
        confirmation,
      );
      if (!confirmed.confirmed) return confirmed.result;

      const requestId = crypto.randomUUID();
      const payload: ApprovalEvent = { approverId: ctx.userId, requestId };
      try {
        await withSpan("workflow.send_event", { "stockroom.report_id": report_id, "stockroom.request_id": requestId, "stockroom.event_type": APPROVAL_EVENT }, async () =>
          (await env.SALES_REPORT.get(report_id)).sendEvent({ type: APPROVAL_EVENT, payload }),
        );
      } catch (error) {
        console.error({ event: "report.approve_failed", reportId: report_id, requestId, ...errorForLog(error) });
        return withErrorType(problem(`The approval couldn't be sent to report ${report_id}'s run. Check it with get_report_status, then try again.`), "workflow");
      }
      // Only a note for get_report_status; the run records the approver itself.
      await forTenant(ctx, (db) => db.query(NOTE_APPROVAL_SQL, [ctx.orgId, report_id]), { write: true }).catch(() => {});

      console.log({ event: "report.approval_sent", reportId: report_id, requestId });
      return {
        content: [
          {
            type: "text",
            text:
              `Approved: sales report ${report_id} for ${describePeriod(periodFromDates(row.period_from, row.period_to))} will be published in about ${COOLING_OFF}, once the ` +
              "server has checked that you are still an admin and its starter is still a member. Check with get_report_status.",
          },
        ],
        structuredContent: { report_id, approval_sent: true as const },
      };
    },
  );
}

function notWaiting(reportId: string, status: string): string {
  switch (status) {
    case "running":
    case "awaiting_confirmation":
      return `Report ${reportId} is still being built, so there is nothing to approve yet. Check it with get_report_status.`;
    case "published":
      return `Report ${reportId} is already published.`;
    default:
      return `Report ${reportId} ended as ${status} and can't be approved. Start a new report if it is still needed.`;
  }
}

function problem(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: `${message} Nothing was approved.` }] };
}
