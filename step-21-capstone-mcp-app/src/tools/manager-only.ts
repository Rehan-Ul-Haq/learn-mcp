import type { CallToolResult } from "@modelcontextprotocol/server";
import { withOutcome } from "../security/outcome";
import type { TenantContext } from "../tenant/context";

// The answer staff get from a manager's tool, or null for a manager. Every
// such tool calls this first, before it reads or changes anything.
// `action` completes "only managers can ...".
export function refuseUnlessManager(ctx: TenantContext, action: string): CallToolResult | null {
  if (ctx.role === "manager") return null;
  return withOutcome(
    {
      isError: true,
      content: [
        {
          type: "text",
          text:
            `Forbidden (403): only managers can ${action}, and your role in this company is "${ctx.role}". ` +
            "Ask one of your company's managers if you need this.",
        },
      ],
    },
    "refused", // for the audit log: a refusal, not a failure
  );
}

// The sentence each of these tools adds to its description.
export const MANAGERS_ONLY =
  "Only managers may use this; for anyone else it returns a 'Forbidden (403)' error, which you should explain rather than retry.";
