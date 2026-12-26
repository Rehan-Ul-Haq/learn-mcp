// Step 16, instruction 6 (SECURITY.md R3, R8, R11): the Tasks and Events
// methods, rate-limited and audited like the tools.
//
// These methods aren't tools, so src/security/instrument.ts doesn't see them.
// Each handler is wrapped here instead:
//
//   low.setRequestHandler("events/subscribe", { params }, guardMethod(ctx, "events/subscribe", "write", true, async (params) => ...));
//
//   kind     which limit the call takes a token from: "write" for methods that
//            change something (subscribe, unsubscribe, a task's answer or
//            cancel), "read" for the rest (list, poll, a task's status).
//   audited  whether it leaves an audit row: the four that change something.
//
// Step 17: each call is also logged and traced, like a tool call
// (src/observability/calls.ts), with the event name method.call.
//
// Step 20: the Events methods also take a call from the company's plan, like a
// tool: an app that polls all day would otherwise keep the database awake for
// free. The Tasks methods don't: they follow work already paid for.
//
// A refused call throws, as a JSON-RPC error the client shows, and changes
// nothing.

import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { takeUsage } from "../billing/gate";
import { userState } from "../state/user-state-client";
import { READ_LIMIT, WRITE_LIMIT, WRITE_WINDOW_MS } from "../state/user-state";
import type { TenantContext } from "../tenant/context";
import { observeCall } from "../observability/calls";
import { recordAudit } from "./audit";
import { errorForLog } from "./log";
import { type Outcome, outcomeOf } from "./outcome";

const METERED: ReadonlySet<string> = new Set(["events/poll", "events/subscribe", "events/unsubscribe"]);

export function guardMethod<P, C, R>(
  ctx: TenantContext,
  method: string,
  kind: "read" | "write",
  audited: boolean,
  handler: (params: P, call: C) => Promise<R>,
): (params: P, call: C) => Promise<R> {
  return (params, call) => {
    const started = Date.now();
    let outcome: Outcome = "error";
    const run = async (): Promise<R> => {
      try {
        const state = userState(ctx);
        const token = kind === "write" ? await state.takeWriteToken() : await state.takeToken("read");
        if (!token.ok) {
          outcome = "rate_limited";
          const limit = kind === "write" ? WRITE_LIMIT : READ_LIMIT;
          throw new ProtocolError(
            ProtocolErrorCode.InvalidRequest,
            `Rate limit reached: at most ${limit} ${kind === "write" ? "changes" : "reads"} per user every ${WRITE_WINDOW_MS / 1000} seconds. ` +
              `Nothing was done. Try again in ${token.retryAfterSeconds} second(s).`,
          );
        }
        const taken = METERED.has(method) ? await takeUsage(ctx, { tool_calls: 1 }) : null;
        if (taken && !taken.ok) {
          outcome = outcomeOf(taken.result);
          const text = taken.result.content.map((block) => (block.type === "text" ? block.text : "")).join(" ");
          throw new ProtocolError(outcome === "plan_limit" ? ProtocolErrorCode.InvalidRequest : ProtocolErrorCode.InternalError, text);
        }
        const result = await handler(params, call).catch(async (error: unknown) => {
          // Our own failure doesn't cost the company a call; a refusal does.
          if (!(error instanceof ProtocolError) || error.code === ProtocolErrorCode.InternalError) await taken?.giveBack();
          throw error;
        });
        outcome = "ok";
        return result;
      } catch (error) {
        // A refusal by rule (not an admin, a bad URL, an unknown event) is the
        // caller's request being refused, not the server failing.
        if (outcome !== "rate_limited" && outcome !== "plan_limit" && error instanceof ProtocolError) {
          outcome = error.code === ProtocolErrorCode.InternalError ? "error" : "refused";
        }
        throw error;
      } finally {
        if (audited) recordAudit(ctx, { action: method, outcome, durationMs: Date.now() - started, startedAt: started, args: withoutMeta(params) });
      }
    };
    return observeCall(ctx, { event: "method.call", method }, run, (ended) =>
      outcome === "error" && "thrown" in ended ? { outcome, errorType: errorForLog(ended.thrown).error } : { outcome },
    );
  };
}

// The method's parameters without the per-request envelope (_meta), for the
// arguments digest.
function withoutMeta(params: unknown): Record<string, unknown> {
  if (params === null || typeof params !== "object") return {};
  const { _meta: _envelope, ...rest } = params as Record<string, unknown>;
  return rest;
}
