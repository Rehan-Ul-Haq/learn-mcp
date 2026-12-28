import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { ROLES, type TenantContext } from "../tenant/context";
import { MANAGERS_ONLY, refuseUnlessManager } from "./manager-only";
import { needs } from "../auth/scopes";
import { markUntrusted, quoted } from "../security/untrusted";

// A manager's tool. Everyone sees it in tools/list, but staff get a clear "403"
// error instead of an answer, so the model can explain why rather than retry.
//
// The company comes from the tenant context, never from an argument, so a
// manager can only ever list their own.

const MAX_PAGE = 100;

export function registerListCompanyMembers(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "list_company_members",
    {
      scopeChallenge: needs.admin,
      title: "List company members",
      description:
        "List the people in the company the user is signed in to, with each person's name, email, role " +
        `(manager or staff) and when they joined. ${MANAGERS_ONLY} ` +
        "Use this when a manager asks who is in their company, who the managers are, or whether someone has access. " +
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
      const refused = refuseUnlessManager(ctx, "list company members");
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
        // A role outside the two (added by hand in the database) is shown as
        // the least powerful one rather than breaking the list.
        role: row.role === "manager" ? ("manager" as const) : ("staff" as const),
        // Better Auth stores dates in D1 as ISO 8601 text already.
        joinedAt: row.createdAt,
      }));
      const nextCursor = results.length > limit ? String(offset + limit) : null;

      // Display names are typed by each member (or come from their
      // sign-in provider), so each is one quoted line and the result is
      // marked as data (src/security/untrusted.ts).
      const lines = members.map((m) => `- ${quoted(m.name || m.email)} <${quoted(m.email)}>: ${m.role}`);
      const text =
        members.length === 0
          ? "No more people."
          : `${members.length} person(s) in the company:\n${lines.join("\n")}` +
            (nextCursor ? "\nMore people are available: pass nextCursor as cursor to see them." : "");
      return markUntrusted(
        { content: [{ type: "text", text }], structuredContent: { members, nextCursor } },
        members.length > 0 ? ["display names", "emails"] : [],
      );
    },
  );
}
