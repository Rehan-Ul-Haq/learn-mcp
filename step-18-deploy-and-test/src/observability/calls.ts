// Step 17: one log line and one span for every MCP call, tool or method.
//
//   {"event":"tool.call","tool":"list_orders","userId":"...","orgId":"...",
//    "clientId":"...","outcome":"ok","durationMs":212}
//
// One JSON object, so Workers Logs indexes each field and you can filter on
// it (OBSERVABILITY.md has the queries). It holds IDs, never the arguments, a
// name, an email, a token or an error's text. The audit log
// (src/security/audit.ts) is the company's own record, kept in Neon; this is
// ours, for finding out what broke, and Cloudflare deletes it after 7 days.

import type { Outcome } from "../security/outcome";
import type { TenantContext } from "../tenant/context";
import { withSpan } from "./spans";

export interface CallEnd {
  outcome: Outcome;
  // Why it failed. The first group is the caller's to fix, the rest are ours:
  //   invalid_input   the arguments didn't match the tool's schema
  //   unknown_tool    no tool has that name
  //   tool_error      the tool said no, and told the model why (no such customer)
  //   database, workers_ai, queue, workflow   that service failed
  //   invalid_output  the tool's answer didn't match its own schema: a bug
  //   anything else   the class of an error nobody caught: a bug
  errorType?: string;
}
const CALLERS_TO_FIX: ReadonlySet<string> = new Set(["invalid_input", "unknown_tool", "tool_error"]);

// Runs `work` inside a span, then logs how it ended. `endOf` reads the ending
// from the result or from what was thrown; a throw goes on to the caller.
export function observeCall<T>(
  ctx: TenantContext,
  call: { event: "tool.call"; tool: string } | { event: "method.call"; method: string },
  work: () => Promise<T>,
  endOf: (ended: { result: T } | { thrown: unknown }) => CallEnd,
): Promise<T> {
  const { event, ...what } = call;
  const who = { userId: ctx.userId, orgId: ctx.orgId };
  const name = "tool" in what ? { "mcp.method.name": "tools/call", "gen_ai.tool.name": what.tool } : { "mcp.method.name": what.method };
  return withSpan(event, { ...name, "user.id": who.userId, "stockroom.org_id": who.orgId }, async (span) => {
    const started = Date.now();
    const finish = ({ outcome, errorType }: CallEnd) => {
      span.setAttributes({ "stockroom.outcome": outcome, "error.type": errorType });
      const line = { event, ...what, ...who, clientId: ctx.clientId.slice(0, 200), outcome, durationMs: Date.now() - started, errorType };
      // Error level only when we have something to fix, so filtering on it
      // finds our failures and not a model's typing mistakes.
      if (errorType !== undefined && !CALLERS_TO_FIX.has(errorType)) console.error(line);
      else console.log(line);
    };
    let result: T;
    try {
      result = await work();
    } catch (thrown) {
      finish(endOf({ thrown }));
      throw thrown;
    }
    finish(endOf({ result }));
    return result;
  });
}
