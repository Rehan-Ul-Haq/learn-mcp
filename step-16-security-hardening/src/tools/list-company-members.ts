import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { ROLES, type TenantContext } from "../tenant/context";
import { refuseUnlessAdmin } from "./admin-only";
import { needs } from "../auth/scopes";
import { markUntrusted, quoted } from "../security/untrusted";

// The first admin-only tool. Everyone sees it in tools/list, but only an admin
// of the company the user connected with gets an answer. A member gets a clear
// "403" error instead, so the model can explain why rather than retry.
//
// The company comes from the tenant context, never from an argument, so an
// admin can only ever list their own company. The role is the one looked up
// in the database for this request (src/tenant/context.ts), so demoting an
// admin takes effect on their very next call.

const MAX_PAGE = 100;

export function registerListCompanyMembers(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "list_company_members",
    {
      // Step 16: the token must carry company:admin (src/auth/scopes.ts).
      scopeChallenge: needs.admin,
      title: "List company members",
      description:
        "List the people in the company the user is signed in to, with each person's name, email, role " +
        "(admin or member) and when they joined. Only company admins may use this; for anyone else it " +
        "returns a 'Forbidden (403)' error, which you should explain to the user rather than retry. " +
        "Use this when an admin asks who is in their company, who the admins are, or whether someone has access. " +
        "Returns at most `limit` people, oldest member first; if `nextCursor` is not null, pass it as `cursor` for the next page.",
      inputSchema: z.strictObject({
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_PAGE)
          .default(50)
          .describe(`How many people to return, from 1 to ${MAX_PAGE}. Defaults to 50.`),
        cursor: z
          .string()
          .regex(/^\d{1,6}$/, "Use the nextCursor from a previous list_company_members call.")
          .optional()
          .describe("The `nextCursor` from a previous list_company_members call. Omit it for the first page."),
      }),
      outputSchema: z.object({
        members: z.array(
          // No user IDs: nothing takes one as input, so the model has no use
          // for them, and a result should carry only what it needs.
          z.object({
            name: z.string(),
            email: z.string(),
            role: z.enum(ROLES),
            joinedAt: z.string().describe("When they joined the company, as an ISO 8601 timestamp in UTC."),
          }),
        ),
        nextCursor: z.string().nullable().describe("Pass as `cursor` for the next page; null when there are no more people."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ limit, cursor }) => {
      // The check comes first, before any data is read.
      const refused = refuseUnlessAdmin(ctx, "list company members");
      if (refused) return refused;

      // The cursor is a plain offset into a stable order. Read one extra row
      // to know whether another page exists.
      const offset = cursor ? Number(cursor) : 0;
      const { results } = await env.AUTH_DB.prepare(
        `SELECT u.name, u.email, m.role, m.createdAt
           FROM member m JOIN user u ON u.id = m.userId
          WHERE m.organizationId = ?
          ORDER BY m.createdAt, m.id
          LIMIT ? OFFSET ?`,
      )
        .bind(ctx.orgId, limit + 1, offset)
        .all<{ name: string; email: string; role: string; createdAt: string }>();

      const page = results.slice(0, limit);
      const members = page.map((row) => ({
        name: row.name,
        email: row.email,
        // A role outside admin/member (added by hand in the database) is
        // shown as the least powerful one rather than breaking the list.
        role: row.role === "admin" ? ("admin" as const) : ("member" as const),
        // Better Auth stores dates in D1 as ISO 8601 text already.
        joinedAt: row.createdAt,
      }));
      const nextCursor = results.length > limit ? String(offset + limit) : null;

      // Step 16: display names are typed by each member (or come from their
      // sign-in provider), so each is one quoted line and the result is
      // marked as data (src/security/untrusted.ts).
      const lines = members.map((m) => `- ${quoted(m.name || m.email)} <${quoted(m.email)}>: ${m.role}`);
      const text =
        members.length === 0
          ? "No more members."
          : `${members.length} member(s):\n${lines.join("\n")}` +
            (nextCursor ? "\nMore members are available: pass nextCursor as cursor to see them." : "");
      return markUntrusted(
        { content: [{ type: "text", text }], structuredContent: { members, nextCursor } },
        members.length > 0 ? ["display names", "emails"] : [],
      );
    },
  );
}
