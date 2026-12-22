// A sales report seen as an MCP task (the Tasks extension,
// io.modelcontextprotocol/tasks, schema 2026-07-28). Pure: it turns the
// report's row in Neon, plus what the Workflow engine says about its run,
// into the task object that tool calls and tasks/get return. No clock, no
// database, so test/report-task-mapping.test.ts checks every status.
//
// The task ID is the report ID, which is also the Workflow run's ID. The row
// is the source of truth; the engine only matters while the row says the
// report is still being built (did the run fail, or was it terminated?).
//
//   row status (engine)                       task status      payload
//   running                                   working          statusMessage: the step ("reading orders: page 3 of 7")
//   running (engine errored)                  failed           error
//   running (engine terminated)               cancelled
//   awaiting_confirmation                     input_required   inputRequests: the size question
//   awaiting_confirmation, answer received    working          (the run is checking the answer)
//   any status once the totals are saved      completed        result: the saved report
//   refused before saving                     completed        result with isError: the reason
//   cancelled                                 cancelled        statusMessage: the reason
//   failed before saving                      failed           error: the reason
//
// "Completed" means the report was built and saved. Approval and publishing
// carry on in the same run, outside the task (approve_report,
// get_report_status), so a completed task's result never changes afterwards:
// it shows the saved totals, which nothing changes once saved.

import type { CallToolResult } from "@modelcontextprotocol/server";
import { describePeriod, type Period, periodFromDates } from "../reports/period";
import type { RunView } from "../reports/run";
import { ANSWER_RECEIVED_STEP } from "../reports/store";
import type { SalesReport } from "../reports/totals";
import { markUntrusted, quoted } from "../security/untrusted";

// How long the server promises to keep a task, from its creation: a week,
// like the wait for approval. The row in Neon outlives it anyway.
export const TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// How often a client should ask: a report builds in a minute or two.
export const POLL_INTERVAL_MS = 5_000;
// The key of the one question a report task can ask. Keys must never be
// reused within a task, and a report asks at most once.
export const CONFIRM_KEY = "confirm-size";

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

// What tasks/get returns (the SDK adds resultType: "complete"), and, with
// resultType: "task", what generate_sales_report returns.
export interface TaskObject {
  taskId: string;
  status: TaskStatus;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number;
  pollIntervalMs?: number;
  inputRequests?: Record<string, { method: "elicitation/create"; params: Record<string, unknown> }>;
  result?: CallToolResult;
  error?: { code: number; message: string };
}

// The row, as TASK_REPORT_SQL reads it.
export interface TaskRow {
  report_id: string;
  status: string;
  status_reason: string | null;
  current_step: string | null;
  confirm_orders: number | null;
  period_from: string; // "YYYY-MM-DD"
  period_to: string; // exclusive
  totals: SalesReport | null;
  created_at: string;
  updated_at: string;
}

// JSON-RPC's internal error: the code a failed task carries.
const INTERNAL_ERROR = -32603;

export function reportTask(row: TaskRow, run: RunView | null): TaskObject {
  const base = {
    taskId: row.report_id,
    createdAt: row.created_at,
    lastUpdatedAt: row.updated_at,
    ttlMs: TASK_TTL_MS,
  };
  const period = periodFromDates(row.period_from, row.period_to);

  // Built and saved: complete, whatever has happened to its approval since.
  if (row.totals) {
    return { ...base, status: "completed", statusMessage: "The report is built and saved.", result: reportResult(row.report_id, row.totals) };
  }

  switch (row.status) {
    case "running":
      // Step 16: the engine's error can quote anything a step threw, so it is
      // shown as one quoted line, as data.
      if (run?.status === "errored") return failed(base, `The report couldn't be built${run.error ? ` (${quoted(run.error)})` : ""}. Start it again.`);
      if (run?.status === "terminated") return { ...base, status: "cancelled", statusMessage: "The report was cancelled." };
      return { ...base, status: "working", statusMessage: progress(row.current_step), pollIntervalMs: POLL_INTERVAL_MS };

    case "awaiting_confirmation":
      if (run?.status === "errored") return failed(base, "The report couldn't be built. Start it again.");
      if (run?.status === "terminated") return { ...base, status: "cancelled", statusMessage: "The report was cancelled." };
      if (row.current_step === ANSWER_RECEIVED_STEP) {
        return { ...base, status: "working", statusMessage: "Your answer was received; checking it.", pollIntervalMs: POLL_INTERVAL_MS };
      }
      return {
        ...base,
        status: "input_required",
        statusMessage: "Waiting for you to confirm the report's size.",
        pollIntervalMs: POLL_INTERVAL_MS,
        inputRequests: { [CONFIRM_KEY]: sizeQuestion(period, row.confirm_orders ?? 0) },
      };

    case "refused":
      // A business refusal (the starter left before it was built, or the
      // period has too many orders) is the tool's own answer, so the task
      // completes with an error result: "failed" is for execution errors.
      return {
        ...base,
        status: "completed",
        statusMessage: "The report was not built.",
        result: { isError: true, content: [{ type: "text", text: `Sales report ${row.report_id} was not built. ${row.status_reason ?? ""}`.trim() }] },
      };

    case "cancelled":
      return { ...base, status: "cancelled", statusMessage: row.status_reason ?? "The report was cancelled." };

    default:
      // 'failed', or a status that can't have come without totals.
      return failed(base, row.status_reason ?? "The report couldn't be built. Start it again.");
  }
}

// The size question, as an elicitation form: what the report covers, how
// many orders that is, and one yes-or-no field.
export function sizeQuestion(period: Period, orders: number) {
  return {
    method: "elicitation/create" as const,
    params: {
      mode: "form",
      message:
        `This sales report covers ${describePeriod(period)}, ${orders.toLocaleString("en-US")} orders: more than a year of sales, ` +
        "so it takes longer to build. Build it?",
      requestedSchema: {
        type: "object",
        properties: {
          confirm: {
            type: "boolean",
            title: "Build this report",
            description: "Yes to build the report; no to cancel it.",
            default: false,
          },
        },
        required: ["confirm"],
      },
    },
  };
}

// What a completed task returns: what generate_sales_report would have
// returned had it waited for the report. A short summary for the model, and
// the full saved report as structured content (for the TaskStatus widget).
export function reportResult(reportId: string, report: SalesReport): CallToolResult {
  const best = report.orders > 0 ? [...report.months].sort((a, b) => b.revenue - a.revenue)[0] : null;
  const lines = [
    `Sales report ${reportId} for ${describePeriod(report.period)} is built and saved.`,
    `Totals: ${report.orders} orders, ${report.units} units, revenue ${money(report.revenue)}.`,
  ];
  if (best) lines.push(`Best month: ${best.name} (${money(best.revenue)}).`);
  // Step 16: product and customer names are other people's text: each is one
  // quoted line, and the result is marked as data (src/security/untrusted.ts).
  if (report.products.length > 0) lines.push(`Top products: ${report.products.slice(0, 3).map((p) => `${quoted(p.name)} (${money(p.revenue)})`).join(", ")}.`);
  if (report.customers.length > 0) lines.push(`Top customers: ${report.customers.slice(0, 3).map((c) => `${quoted(c.name)} (${money(c.revenue)})`).join(", ")}.`);
  lines.push("It now waits for a company admin to approve it with approve_report; get_report_status shows whether it has been published.");
  const fields = [...(report.products.length > 0 ? ["product names"] : []), ...(report.customers.length > 0 ? ["customer names"] : [])];
  return markUntrusted(
    {
      content: [{ type: "text", text: lines.join("\n") }],
      structuredContent: { report_id: reportId, report },
    },
    fields,
  );
}

function failed(base: Omit<TaskObject, "status">, message: string): TaskObject {
  return { ...base, status: "failed", statusMessage: message, error: { code: INTERNAL_ERROR, message } };
}

// The run's current step, as the task's progress message.
function progress(step: string | null): string {
  if (!step) return "Starting: counting the period's orders.";
  return step.charAt(0).toUpperCase() + step.slice(1) + ".";
}

function money(value: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
