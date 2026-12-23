// The MCP Tasks extension (io.modelcontextprotocol/tasks, schema 2026-07-28),
// for sales reports. generate_sales_report answers a client that supports
// Tasks with a task handle; this file answers the three methods a client then
// uses on that handle:
//
//   tasks/get     where the report has got: working (with the step it is
//                 on), input_required (the size question), completed (the
//                 saved report), failed or cancelled
//   tasks/update  the answer to the size question; forwarded to the
//                 Workflow run, which re-checks it before going on
//   tasks/cancel  stops a report still being built, and terminates its run
//
// The SDK has no server side for this extension, so we register the methods
// ourselves, the way its SkillsExtension does (step 10): setRequestHandler
// with our own Zod schema (the SDK lets tasks/get and tasks/cancel be
// registered again for this extension on the 2026-07-28 protocol; tasks/update
// is a plain extension method), then the capability. It also checks the
// Mcp-Name header against params.taskId on all three, as the spec's HTTP
// binding asks.
//
// Who may use a task: the company comes only from the verified token (row-
// level security plus org_id = $1), and only the user who started the report
// sees it as a task (TASK_REPORT_SQL). Another company's task ID, a
// colleague's, and an ID nobody used all get the same -32602 "Task not
// found", so a guessed ID reveals nothing. The tenant module has already
// re-checked the caller's membership for this request (step 7), so a user
// removed from the company can't call these at all.

import { env } from "cloudflare:workers";
import { CLIENT_CAPABILITIES_META_KEY, type McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { CONFIRM_EVENT, type ConfirmEvent } from "../reports/params";
import { runStatus } from "../reports/run";
import { ANSWER_RECEIVED_STEP, END_REPORT_SQL, NOTE_ANSWER_SQL, TASK_REPORT_SQL } from "../reports/store";
import type { TenantContext } from "../tenant/context";
import { CONFIRM_KEY, reportTask, type TaskObject, type TaskRow } from "./report-task";
import { errorForLog } from "../security/log";
import { guardMethod } from "../security/methods";
import { withSpan } from "../observability/spans";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

// Whether the client declared the Tasks extension on THIS request (the
// 2026-07-28 protocol has no session: capabilities come with each request).
// A tool may answer with a task only when it did.
export function clientSupportsTasks(extra: { mcpReq: { envelope?: Record<string, unknown> } }): boolean {
  const capabilities = extra.mcpReq.envelope?.[CLIENT_CAPABILITIES_META_KEY] as { extensions?: Record<string, unknown> } | undefined;
  return capabilities?.extensions?.[TASKS_EXTENSION] !== undefined;
}

// Task IDs are report IDs: random UUIDs. Anything else is simply not found.
const taskIdSchema = z.string().max(200);
const getParams = z.looseObject({ taskId: taskIdSchema });
// inputResponses is a reserved field: the SDK lifts it out of params into
// ctx.mcpReq.inputResponses (as for any answer to an input request), so it is
// read from there, and only taskId is checked here.
const updateParams = z.looseObject({ taskId: taskIdSchema });
// An answer to an elicitation form ("per MRTR"): accept with the form's
// content, or decline, or cancel.
const answerSchema = z.looseObject({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.looseObject({ confirm: z.boolean().optional() }).optional(),
});

export function attachTasks(server: McpServer, ctx: TenantContext): void {
  const low = server.server;

  low.setRequestHandler("tasks/get", { params: getParams }, guardMethod(ctx, "tasks/get", "read", false, async ({ taskId }) => {
    const row = await ownTask(ctx, taskId);
    // Live news from the engine, only while the report is still being built.
    const live = row.status === "running" || row.status === "awaiting_confirmation" ? await runStatus(row.report_id) : null;
    return wire(reportTask(row, live));
  }));

  low.setRequestHandler("tasks/update", { params: updateParams }, guardMethod(ctx, "tasks/update", "write", true, async ({ taskId }, request) => {
    const row = await ownTask(ctx, taskId);
    const raw = request.mcpReq.inputResponses?.[CONFIRM_KEY];
    // Only an answer to the open question counts. A late or repeated answer,
    // or one for a key we never asked, is ignored, as the spec says.
    if (raw === undefined || row.status !== "awaiting_confirmation" || row.current_step === ANSWER_RECEIVED_STEP) return {};
    const answer = answerSchema.safeParse(raw);
    if (!answer.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `The answer to ${CONFIRM_KEY} isn't an elicitation result.`);

    // The answer goes to the run, which decides: it checks, when it gets it,
    // that the answer is the starter's and that they are still a member.
    // userId comes from this caller's verified token, never from the answer.
    const requestId = crypto.randomUUID();
    const payload: ConfirmEvent = {
      userId: ctx.userId,
      accepted: answer.data.action === "accept" && answer.data.content?.confirm === true,
      requestId,
    };
    try {
      await withSpan("workflow.send_event", { "stockroom.report_id": row.report_id, "stockroom.request_id": requestId, "stockroom.event_type": CONFIRM_EVENT }, async () =>
        (await env.SALES_REPORT.get(row.report_id)).sendEvent({ type: CONFIRM_EVENT, payload }),
      );
    } catch (error) {
      console.error({ event: "task.answer_failed", reportId: row.report_id, requestId, ...errorForLog(error) });
      throw new ProtocolError(ProtocolErrorCode.InternalError, "The answer couldn't be delivered to the report's run. Try again.");
    }
    await forTenant(ctx, (db) => db.query(NOTE_ANSWER_SQL, [ctx.orgId, row.report_id]), { write: true }).catch(() => {});
    console.log({ event: "task.answered", reportId: row.report_id, requestId, accepted: payload.accepted });
    return {};
  }));

  low.setRequestHandler("tasks/cancel", { params: getParams }, guardMethod(ctx, "tasks/cancel", "write", true, async ({ taskId }) => {
    const row = await ownTask(ctx, taskId);
    // A task that has ended stays as it ended: a saved report keeps waiting
    // for approval. (Cancellation is cooperative in the spec.)
    if (row.status !== "running" && row.status !== "awaiting_confirmation") return {};
    // The row first, guarded by the statuses it may end from, so the run's own
    // guarded writes (save, resume) find it cancelled and change nothing...
    await forTenant(
      ctx,
      (db) => db.query(END_REPORT_SQL, [ctx.orgId, row.report_id, "cancelled", "Cancelled: you cancelled it.", ["running", "awaiting_confirmation"]]),
      { write: true },
    );
    // ...then the run itself. It may have just finished; that's fine.
    try {
      await withSpan("workflow.terminate", { "stockroom.report_id": row.report_id }, async () => (await env.SALES_REPORT.get(row.report_id)).terminate());
    } catch (error) {
      console.warn({ event: "task.terminate_failed", reportId: row.report_id, ...errorForLog(error) });
    }
    console.log({ event: "task.cancelled", reportId: row.report_id });
    return {};
  }));

  // Declared in server/discover, like the skills extension.
  low.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });
}

// The caller's own report, as a task, or -32602 "Task not found".
async function ownTask(ctx: TenantContext, taskId: string): Promise<TaskRow> {
  if (!z.uuid().safeParse(taskId).success) throw notFound();
  let row: TaskRow | undefined;
  try {
    row = await forTenant(ctx, async (db) => (await db.query<TaskRow>(TASK_REPORT_SQL, [ctx.orgId, taskId, ctx.userId])).rows[0]);
  } catch (error) {
    console.error({ event: "task.read_failed", ...errorForLog(error) });
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The task couldn't be read. Try again in a moment.");
  }
  if (!row) throw notFound();
  return row;
}

function notFound(): ProtocolError {
  return new ProtocolError(ProtocolErrorCode.InvalidParams, "Failed to retrieve task: Task not found");
}

// The task as the wire carries it: only the fields its status uses.
function wire(task: TaskObject): Record<string, unknown> {
  return Object.fromEntries(Object.entries(task).filter(([, value]) => value !== undefined));
}
