import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { ROLES, type TenantContext } from "../tenant/context";
import { needs } from "../auth/scopes";
import { markUntrusted, quoted } from "../security/untrusted";

// Shows who the server thinks is calling. Useful right after connecting, to
// check you signed in as the right person in the right company, and the
// simplest example of a tool using the tenant context: it takes no
// arguments, because who you are never comes from the model.
export function registerWhoAmI(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "whoami",
    {
      scopeChallenge: needs.read,
      title: "Who am I signed in as?",
      description:
        "Show the Stockroom account this connection is signed in as: the user's name and email, " +
        "the company they chose when they connected (its name and ID), and their role in it (manager or staff). " +
        "Use this when the user asks who they are signed in as, which company they are working in, " +
        "or what they are allowed to do. A connection works in one company only: to work in another, the user " +
        "disconnects Stockroom in this app's settings, connects it again and chooses that company.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        userId: z.string(),
        name: z.string(),
        email: z.string(),
        companyId: z.string(),
        companyName: z.string(),
        role: z.enum(ROLES),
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
      // The company's name was typed by whoever created it, and the
      // display name may come from a sign-in provider, so both are quoted and
      // the result is marked as data (src/security/untrusted.ts).
      return markUntrusted({
        content: [
          {
            type: "text",
            // Some clients give the model only this text, not the structured
            // result, so it includes the company ID too.
            text:
              `Signed in as ${quoted(result.name || result.email)} (${quoted(result.email)}), ${result.role} of ${quoted(result.companyName)} ` +
              `(companyId: ${result.companyId}).`,
          },
        ],
        structuredContent: result,
      }, ["display names", "company names"]);
    },
  );
}
