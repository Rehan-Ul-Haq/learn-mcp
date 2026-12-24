import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { listCompanies } from "../auth/companies";
import type { TenantContext } from "../tenant/context";
import { needs } from "../auth/scopes";
import { markUntrusted, quoted } from "../security/untrusted";

// The one tool that looks past the current company: it lists the user's OWN
// memberships, by the user ID in their token. It can't switch company. A token
// speaks for one company for its whole life, so switching means reconnecting.

const HOW_TO_SWITCH =
  "To work in another company, disconnect Stockroom in this app's connector settings, connect it again, and choose that company. " +
  "It can't be switched from this chat.";

export function registerListMyCompanies(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "list_my_companies",
    {
      // Step 16: the token must carry sales:read (src/auth/scopes.ts).
      scopeChallenge: needs.read,
      title: "List my companies",
      description:
        "List the companies the user belongs to, their role in each, and which one this connection works in. " +
        "Use this when the user asks which companies they have, or wants to switch company or see another company's data. " +
        "No tool can switch company: tell the user to reconnect Stockroom and choose the other company.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        companies: z.array(z.object({ name: z.string(), role: z.string(), current: z.boolean() })),
        how_to_switch: z.string(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const companies = (await listCompanies(env.AUTH_DB, ctx.userId)).map(({ id, name, role }) => ({
        name,
        role,
        current: id === ctx.orgId,
      }));
      // Step 16: company names were typed by whoever created each company, so
      // each is one quoted line and the result is marked as data.
      const lines = companies.map((c) => `- ${quoted(c.name)}: ${c.role}${c.current ? " (this connection)" : ""}`);
      return markUntrusted(
        {
          content: [{ type: "text", text: `${lines.join("\n")}\n\n${HOW_TO_SWITCH}` }],
          structuredContent: { companies, how_to_switch: HOW_TO_SWITCH },
        },
        companies.length > 0 ? ["company names"] : [],
      );
    },
  );
}
