// Step 16, instruction 6 (SECURITY.md R8 and R11): every tool, rate-limited
// and audited, in one place.
//
// createServer() calls instrumentTools(server, ctx) before it registers any
// tool. From then on, every server.registerTool (and registerAppTool, which
// calls it) wraps the tool's handler so that each call:
//
//   1. takes a token from the user's limit, by what the tool does:
//        a search by meaning (it spends Workers AI)  SEARCH_LIMIT a minute
//        any other read-only tool                    READ_LIMIT a minute
//        a tool that writes                          its own WRITE_LIMIT check,
//                                                    already inside the tool
//      A refused call never reaches the tool.
//   2. step 20: takes one call from the company's plan for the month
//      (src/billing/gate.ts), unless the tool is in ALWAYS_AVAILABLE. Over the
//      limit, the call never reaches the tool either.
//   3. runs the tool as it was written. If that did nothing (it only asked for
//      a confirmation, or failed on our side), the call is given back.
//   4. records one audit row: who, which tool, when, how it ended, how long
//      it took, and a digest of the arguments (src/security/audit.ts).
//
// Doing it here, not in each tool, means a tool added later is limited and
// audited without anyone remembering to; test/audit.test.ts checks that every
// tool leaves a row.
//
// Step 17: every call is also logged and traced (src/observability/calls.ts).
// That wraps the SDK's whole tools/call handler, one level further out,
// because the SDK answers a call to an unknown tool, or with arguments that
// don't fit the schema, before the tool's handler runs. Those never did
// anything, so they need no audit row, but they are how a confusing
// description or a broken client shows up.

import type { McpServer } from "@modelcontextprotocol/server";
import { takeUsage } from "../billing/gate";
import { observeCall } from "../observability/calls";
import { checkLimit } from "../state/rate-limit";
import type { TenantContext } from "../tenant/context";
import { recordAudit } from "./audit";
import { errorForLog } from "./log";
import { errorTypeOf, type Outcome, outcomeOf } from "./outcome";

// The tools that embed the question with Workers AI on every call.
export const SEARCH_TOOLS: ReadonlySet<string> = new Set(["search_sales_policy", "find_products"]);

// Step 20: free of the plan's limits, so a company that has reached one can
// still see its plan, pay for a better one, see who it is signed in as, and
// follow work it has already started. The per-minute limit still holds.
export const ALWAYS_AVAILABLE: ReadonlySet<string> = new Set(["get_my_plan", "upgrade_plan", "whoami", "get_report_status", "get_import_status"]);

type Register = McpServer["registerTool"];
type Handler = (request: { params: { name: string } }, call: object) => Promise<unknown>;
// What the tool's own handler did, for the log line written further out.
type Ran = { result: unknown } | { thrown: unknown };

export function instrumentTools(server: McpServer, ctx: TenantContext): void {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => ReturnType<Register>;
  const names = new Set<string>();
  // Keyed by the call's own context object, which the SDK hands to both
  // wrappers. No entry means the SDK answered without running the tool.
  const ran = new WeakMap<object, Ran>();
  observeToolCalls(server, ctx, names, ran);

  // The SDK calls a handler as (args, call) when the tool has an inputSchema,
  // and as (call) when it has none; the wrapper passes on whatever it gets.
  const wrapped = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: (...params: unknown[]) => unknown) => {
    names.add(name);
    const kind = SEARCH_TOOLS.has(name) ? "search" : config.annotations?.readOnlyHint === true ? "read" : null;
    return register(name, config, async (...params: unknown[]) => {
      const started = Date.now();
      const args = params.length > 1 ? (params[0] as Record<string, unknown>) : {};
      const call = params[params.length - 1] as object;
      let result: unknown;
      try {
        result = (kind === null ? null : await checkLimit(ctx, kind)) ?? (await onPlan(ctx, name, () => handler(...params)));
        ran.set(call, { result });
        return result;
      } catch (error) {
        result = { isError: true };
        ran.set(call, { thrown: error });
        throw error;
      } finally {
        recordAudit(ctx, { action: name, outcome: outcomeOf(result), durationMs: Date.now() - started, startedAt: started, args });
      }
    });
  };
  // A typed override would need every overload of registerTool; the wrapper
  // only passes the same three arguments through, so this cast is safe.
  server.registerTool = wrapped as unknown as Register;
}

// The endings that did nothing for the company, so they don't cost it a call.
const NOT_COUNTED: ReadonlySet<Outcome> = new Set(["input_required", "confirmation_needed", "rate_limited", "plan_limit"]);

// Step 20: runs the tool if the company's plan has a call left. The call is
// taken first and given back after, never the other way round: twenty calls at
// once can then never pass the limit together.
async function onPlan(ctx: TenantContext, name: string, run: () => unknown): Promise<unknown> {
  if (ALWAYS_AVAILABLE.has(name)) return run();
  const taken = await takeUsage(ctx, { tool_calls: 1 });
  if (!taken.ok) return taken.result;
  let result: unknown;
  try {
    result = await run();
  } catch (error) {
    await taken.giveBack();
    throw error;
  }
  // errorTypeOf names one of OUR services that failed (database, queue, ...).
  if (NOT_COUNTED.has(outcomeOf(result)) || errorTypeOf(result) !== undefined) await taken.giveBack();
  return result;
}

// Wraps the SDK's tools/call handler, which it installs when the first tool is
// registered. Every other handler passes through untouched.
function observeToolCalls(server: McpServer, ctx: TenantContext, names: ReadonlySet<string>, ran: WeakMap<object, Ran>): void {
  const low = server.server;
  const setHandler = low.setRequestHandler.bind(low) as (...args: unknown[]) => void;
  const wrapped = (method: string, ...rest: unknown[]) => {
    if (method !== "tools/call") return setHandler(method, ...rest);
    const handler = rest[0] as Handler;
    setHandler(method, (request: Parameters<Handler>[0], call: object) => {
      // The name is the caller's text until we know it is one of ours.
      const known = names.has(request.params.name);
      return observeCall(
        ctx,
        { event: "tool.call", tool: known ? request.params.name : "unknown" },
        () => handler(request, call),
        (ended) => {
          if ("thrown" in ended) return { outcome: "error", errorType: known ? errorForLog(ended.thrown).error : "unknown_tool" };
          const outcome = outcomeOf(ended.result);
          return outcome === "error" ? { outcome, errorType: whyItFailed(ended.result, ran.get(call)) } : { outcome };
        },
      );
    });
  };
  // The same cast as registerTool's above: the arguments pass straight through.
  low.setRequestHandler = wrapped as unknown as typeof low.setRequestHandler;
}

function whyItFailed(result: unknown, tool: Ran | undefined): string {
  if (tool === undefined) return "invalid_input"; // the SDK refused the arguments
  if ("thrown" in tool) return errorForLog(tool.thrown).error;
  if (outcomeOf(tool.result) === "ok") return "invalid_output"; // the SDK refused the tool's answer
  return errorTypeOf(result) ?? "tool_error";
}
