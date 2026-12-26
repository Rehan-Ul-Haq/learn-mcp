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
// A refused call throws, as a JSON-RPC error the client shows, and changes
// nothing.

import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { userState } from "../state/user-state-client";
import { READ_LIMIT, WRITE_LIMIT, WRITE_WINDOW_MS } from "../state/user-state";
import type { TenantContext } from "../tenant/context";
import { observeCall } from "../observability/calls";
import { recordAudit } from "./audit";
import { errorForLog } from "./log";
import type { Outcome } from "./outcome";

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
        const result = await handler(params, call);
        outcome = "ok";
        return result;
      } catch (error) {
        // A refusal by rule (not an admin, a bad URL, an unknown event) is the
        // caller's request being refused, not the server failing.
        if (outcome !== "rate_limited" && error instanceof ProtocolError) {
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
