import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import type { Identity } from "../auth/identity";

// Shows who the server thinks is calling. Useful right after connecting, to
// check you signed in as the right person in the right company, and the
// simplest example of a tool using the verified identity: it takes no
// arguments, because who you are never comes from the model.
export function registerWhoAmI(server: McpServer, identity: Identity): void {
  server.registerTool(
    "whoami",
    {
      title: "Who am I signed in as?",
      description:
        "Show the Stockroom account this connection is signed in as: the user's name and email, " +
        "the company they chose when they connected (its name and ID), and their role in it (admin or member). " +
        "Use this when the user asks who they are signed in as, which company they are working in, " +
        "or what they are allowed to do.",
      inputSchema: z.object({}),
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
      // IDs come from the verified identity; the names are looked up for
      // display only.
      const row = await env.AUTH_DB.prepare(
        `SELECT u.name, u.email, o.name AS companyName
           FROM user u, organization o
          WHERE u.id = ? AND o.id = ?`,
      )
        .bind(identity.userId, identity.orgId)
        .first<{ name: string; email: string; companyName: string }>();

      const result = {
        userId: identity.userId,
        name: row?.name ?? "",
        email: row?.email ?? "",
        companyId: identity.orgId,
        companyName: row?.companyName ?? "",
        role: identity.role,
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
