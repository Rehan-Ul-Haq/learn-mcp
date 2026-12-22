// What the sales report Workflow receives: its params (from
// start_sales_report) and the approval event (from approve_report). One Zod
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

// The Workflow's name in the Cloudflare account. The step number keeps it
// apart from later steps' Workflows, which deploy beside this one.
export const SALES_REPORT_WORKFLOW = "learn-mcp-step-13-sales-report";

// The event approve_report sends and the Workflow waits for. Letters, digits,
// "-" and "_" only (the Workflows rule for event types).
export const APPROVAL_EVENT = "report-approval";
// How long a built report waits for an admin's approval before it expires.
export const APPROVAL_TIMEOUT = "7 days";
// The pause between approval and publishing: a cooling-off window in which a
// mistaken approval, or a demotion, still stops the report.
export const COOLING_OFF = "1 minute";

// The years a report may cover. 2000 matches the earliest order an import
// accepts (src/imports/consumer.ts); a later year than this one is refused
// by the tool, because nothing has been sold yet.
export const EARLIEST_YEAR = 2000;
export const LATEST_YEAR = 2100;

export const reportParamsSchema = z.strictObject({
  // The params format's version, so a later step can change it safely.
  v: z.literal(1),
  tenant: tenantEnvelopeSchema,
  // Also the Workflow instance's ID.
  reportId: z.uuid(),
  year: z.number().int().min(EARLIEST_YEAR).max(LATEST_YEAR),
});
export type ReportParams = z.infer<typeof reportParamsSchema>;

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
  | { outcome: "stopped"; status: string };
