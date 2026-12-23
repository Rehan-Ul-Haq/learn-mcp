// What the sales report Workflow receives: its params (from
// start_sales_report or generate_sales_report), the size confirmation (from
// tasks/update, step 14) and the approval event (from approve_report). One Zod
// schema each gives the TypeScript type and the check the Workflow runs on
// what it receives, because a Workflow's type parameter checks nothing at run
// time (the Workflows docs say so).
//
// The params carry the tenant envelope (src/tenant/names.ts) and nothing
// about rights: no role, no database. The job runs long after the tool call
// (it can wait days for approval), so every step that acts looks up the
// user's membership and role again, right before it acts.

import { z } from "zod";
import { tenantEnvelopeSchema } from "../tenant/names";
import { MAX_MONTHS, monthsIn, periodSchema } from "./period";

// The Workflow's name in the Cloudflare account. The step number keeps it
// apart from later steps' Workflows, which deploy beside this one.
export const SALES_REPORT_WORKFLOW = "learn-mcp-step-17-sales-report";

// The event approve_report sends and the Workflow waits for. Letters, digits,
// "-" and "_" only (the Workflows rule for event types).
export const APPROVAL_EVENT = "report-approval";
// How long a built report waits for an admin's approval before it expires.
export const APPROVAL_TIMEOUT = "7 days";
// The pause between approval and publishing: a cooling-off window in which a
// mistaken approval, or a demotion, still stops the report.
export const COOLING_OFF = "1 minute";

// Step 14: the event tasks/update sends when the user who started a report
// longer than 12 months answers the size question, and how long the run waits
// for it before it cancels the report.
export const CONFIRM_EVENT = "size-confirmation";
export const CONFIRM_TIMEOUT = "24 hours";

// The years start_sales_report accepts. 2000 matches the earliest order an
// import accepts (src/imports/consumer.ts); a later year than this one is
// refused by the tool, because nothing has been sold yet.
export const EARLIEST_YEAR = 2000;
export const LATEST_YEAR = 2100;

export const reportParamsSchema = z.strictObject({
  // The params format's version. Step 14 moved from 1 (one calendar year) to
  // 2 (a period of months); this Worker's Workflow has never had a version 1
  // run, because each step deploys its own Workflow.
  v: z.literal(2),
  tenant: tenantEnvelopeSchema,
  // Also the Workflow instance's ID, and the MCP task's ID.
  reportId: z.uuid(),
  // The months the report covers, both included.
  period: periodSchema.refine((p) => p.from <= p.to && monthsIn(p) <= MAX_MONTHS, `A period runs forward, at most ${MAX_MONTHS} months.`),
  // True when nobody needs to be asked about the size: the period is 12
  // months or less, or the user already confirmed it (confirm_large_report,
  // for clients without Tasks). False makes the run ask through the task.
  confirmed: z.boolean(),
});
export type ReportParams = z.infer<typeof reportParamsSchema>;

export const confirmEventSchema = z.strictObject({
  // Who answered, from their own verified token (tasks/update). The run
  // checks it is the starter, and that they are still a member.
  userId: tenantEnvelopeSchema.shape.userId,
  accepted: z.boolean(),
  // The tasks/update call's request ID, to follow it through the logs.
  requestId: z.string().min(1).max(128),
});
export type ConfirmEvent = z.infer<typeof confirmEventSchema>;

export const approvalEventSchema = z.strictObject({
  // The admin who approved, from their own verified token (approve_report).
  approverId: tenantEnvelopeSchema.shape.userId,
  // The approve_report call's request ID, to follow it through the logs.
  requestId: z.string().min(1).max(128),
});
export type ApprovalEvent = z.infer<typeof approvalEventSchema>;

// What a finished run returns: its instance status's `output`.
export type ReportOutcome =
  | { outcome: "published" }
  | { outcome: "refused"; reason: string }
  | { outcome: "expired" }
  | { outcome: "cancelled"; reason: string }
  | { outcome: "stopped"; status: string };
