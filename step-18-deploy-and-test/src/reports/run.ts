// What the Workflow engine says about a report's run. The sales_reports row in
// Neon is the source of truth; the engine only adds live news while a report
// is still being built (is a step being retried? did the run fail, or was it
// terminated?). Shared by src/reports/start.ts, get_report_status and the task
// methods (src/tasks/extension.ts). Moved here from get-report-status.ts in
// step 14.
//
// Call these only for a report the caller may see: a run ID alone never opens
// anything.

import { env } from "cloudflare:workers";
import { withSpan } from "../observability/spans";

// The engine's statuses for a run that will never finish building the report.
export const STOPPED_RUN = ["errored", "terminated", "complete", "unknown"];

export interface RunView {
  status: string; // queued, running, waiting, paused, errored, terminated, complete, or unknown
  error: string | null;
}

// The engine's view of the run. Its error text comes from our own code (a
// DatabaseError's message is safe to show), shortened all the same.
export async function runStatus(reportId: string): Promise<RunView> {
  try {
    const { status, error } = await withSpan("workflow.status", { "stockroom.report_id": reportId }, async () => (await env.SALES_REPORT.get(reportId)).status());
    return { status, error: error ? `${error.name}: ${error.message}`.slice(0, 200) : null };
  } catch {
    return { status: "unknown", error: null }; // no such run (never created, or past its retention)
  }
}

// True when the report's run will never finish it: it errored, was terminated,
// or Cloudflare no longer has it.
export async function runHasStopped(reportId: string): Promise<boolean> {
  return STOPPED_RUN.includes((await runStatus(reportId)).status);
}
