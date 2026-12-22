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
//   2. runs the tool as it was written.
//   3. records one audit row: who, which tool, when, how it ended, how long
//      it took, and a digest of the arguments (src/security/audit.ts).
//
// Doing it here, not in each tool, means a tool added later is limited and
// audited without anyone remembering to; test/audit.test.ts checks that every
// tool leaves a row.

import type { McpServer } from "@modelcontextprotocol/server";
import { checkLimit } from "../state/rate-limit";
import type { TenantContext } from "../tenant/context";
import { recordAudit } from "./audit";
import { outcomeOf } from "./outcome";

// The tools that embed the question with Workers AI on every call.
export const SEARCH_TOOLS: ReadonlySet<string> = new Set(["search_sales_policy", "find_products"]);

type Register = McpServer["registerTool"];

export function instrumentTools(server: McpServer, ctx: TenantContext): void {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => ReturnType<Register>;

  // The SDK calls a handler as (args, call) when the tool has an inputSchema,
  // and as (call) when it has none; the wrapper passes on whatever it gets.
  const wrapped = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: (...params: unknown[]) => unknown) => {
    const kind = SEARCH_TOOLS.has(name) ? "search" : config.annotations?.readOnlyHint === true ? "read" : null;
    return register(name, config, async (...params: unknown[]) => {
      const started = Date.now();
      const args = params.length > 1 ? (params[0] as Record<string, unknown>) : {};
      let result: unknown;
      try {
        result = (kind === null ? null : await checkLimit(ctx, kind)) ?? (await handler(...params));
        return result;
      } catch (error) {
        result = { isError: true };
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
