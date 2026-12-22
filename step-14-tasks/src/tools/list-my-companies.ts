import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { listCompanies } from "../auth/companies";
import type { TenantContext } from "../tenant/context";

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
      const lines = companies.map((c) => `- ${c.name}: ${c.role}${c.current ? " (this connection)" : ""}`);
      return {
        content: [{ type: "text", text: `${lines.join("\n")}\n\n${HOW_TO_SWITCH}` }],
        structuredContent: { companies, how_to_switch: HOW_TO_SWITCH },
      };
    },
  );
}
