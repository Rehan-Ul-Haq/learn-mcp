import type { CallToolResult } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant/context";
import { OUTCOME_META_KEY } from "../security/outcome";

// The answer a non-admin gets from an admin-only tool, or null for an admin.
// Every admin-only tool calls this first, before it reads or changes anything.
// `action` completes "only company admins can ...".
export function refuseUnlessAdmin(ctx: TenantContext, action: string): CallToolResult | null {
  if (ctx.role === "admin") return null;
  return {
    isError: true,
    content: [
      {
        type: "text",
        text:
          `Forbidden (403): only company admins can ${action}, and your role in this company is "${ctx.role}". ` +
          "Ask one of your company's admins if you need this.",
      },
    ],
    // Step 16: recorded in the audit log as a refusal, not a failure.
    _meta: { [OUTCOME_META_KEY]: "refused" },
  };
}
