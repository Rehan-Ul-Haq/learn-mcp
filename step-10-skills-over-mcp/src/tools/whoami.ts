import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";

// Shows who the server thinks is calling. Useful right after connecting, to
// check you signed in as the right person in the right company, and the
// simplest example of a tool using the tenant context: it takes no
// arguments, because who you are never comes from the model.
export function registerWhoAmI(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "whoami",
    {
      title: "Who am I signed in as?",
      description:
        "Show the Stockroom account this connection is signed in as: the user's name and email, " +
        "the company they chose when they connected (its name and ID), and their role in it (admin or member). " +
        "Use this when the user asks who they are signed in as, which company they are working in, " +
        "or what they are allowed to do.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        userId: z.string(),
        name: z.string(),
        email: z.string(),
        companyId: z.string(),
        companyName: z.string(),
        role: z.enum(["admin", "member"]),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      // IDs come from the tenant context; the names are looked up for
      // display only.
      const row = await env.AUTH_DB.prepare(
        `SELECT u.name, u.email, o.name AS companyName
           FROM user u, organization o
          WHERE u.id = ? AND o.id = ?`,
      )
        .bind(ctx.userId, ctx.orgId)
        .first<{ name: string; email: string; companyName: string }>();

      const result = {
        userId: ctx.userId,
        name: row?.name ?? "",
        email: row?.email ?? "",
        companyId: ctx.orgId,
        companyName: row?.companyName ?? "",
        role: ctx.role,
      };
      return {
        content: [
          {
            type: "text",
            // Some clients give the model only this text, not the structured
            // result, so it includes the company ID too.
            text:
              `Signed in as ${result.name || result.email} (${result.email}), ${result.role} of ${result.companyName} ` +
              `(companyId: ${result.companyId}).`,
          },
        ],
        structuredContent: result,
      };
    },
  );
}
