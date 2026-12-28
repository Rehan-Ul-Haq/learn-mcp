import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { memberNames } from "../auth/members";
import { needs } from "../auth/scopes";
import { forTenant } from "../db/tenant";
import { databaseErrorResult, textTable } from "../results";
import { markUntrusted } from "../security/untrusted";
import type { TenantContext } from "../tenant/context";
import { MANAGERS_ONLY, refuseUnlessManager } from "./manager-only";

// A manager reads the company's
// audit log (src/security/audit.ts): who called which tool, when, and how it
// ended. It answers "who removed this person?" from the chat.
//
// No input names a person or a company: the company is the caller's, from
// the token, and the log is read under row-level security. The log itself
// holds user IDs only; the members' names are looked up from D1 when shown,
// so a name is never stored in the log, and a person removed from the
// company shows as their ID only.

const MAX_DAYS = 30;
const MAX_ENTRIES = 50;

const LIST_SQL = `
SELECT audit_id::text AS audit_id,
       to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at,
       actor, client_id, action, outcome, duration_ms, arguments_digest
  FROM audit_log
 WHERE org_id = $1
   AND at > now() - make_interval(days => $2::int)
   AND ($3::text IS NULL OR action = $3)
   AND ($4::bigint IS NULL OR audit_id < $4::bigint)
 ORDER BY audit_log.audit_id DESC
 LIMIT $5`;
// Newest first by insertion: rows can be written a moment out of call order
// (each after its own answer), so `at`, the call's own start time, is what
// the entries show.

const entry = z.object({
  at: z.string(),
  actor: z.string(),
  actor_name: z.string().nullable(),
  client_id: z.string().nullable(),
  action: z.string(),
  outcome: z.string(),
  duration_ms: z.number().int().nullable(),
  arguments_digest: z.string().nullable(),
});

export function registerListAuditLog(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "list_audit_log",
    {
      scopeChallenge: needs.admin,
      title: "Read the company's audit log",
      description:
        "List who did what in the user's company, newest first: the time, the person (their user ID and current name), the AI " +
        "app, the tool, and how it ended (ok, error, refused, confirmation_needed, input_required, rate_limited). It " +
        `never shows the arguments, only a digest of them. ${MANAGERS_ONLY} ` +
        "Use it to answer questions such as 'who removed this person?' or 'what did " +
        "this app do today?'. Pages through older entries with next_cursor.",
      inputSchema: z.strictObject({
        days: z.number().int().min(1).max(MAX_DAYS).default(7).describe(`How many days back to look, 1 to ${MAX_DAYS}. Default 7.`),
        action: z
          .string()
          .regex(/^[a-z_]{1,64}$/, "Use a tool's name, such as remove_member.")
          .optional()
          .describe("Only this tool, such as remove_member. Leave out for all."),
        limit: z.number().int().min(1).max(MAX_ENTRIES).default(20).describe(`How many entries, 1 to ${MAX_ENTRIES}. Default 20.`),
        cursor: z.string().regex(/^\d{1,18}$/).optional().describe("next_cursor from the previous page, to see older entries."),
      }),
      outputSchema: z.object({ entries: z.array(entry), next_cursor: z.string().nullable() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ days, action, limit, cursor }): Promise<CallToolResult> => {
      const refused = refuseUnlessManager(ctx, "read the audit log");
      if (refused) return refused;

      let rows: (Omit<z.infer<typeof entry>, "actor_name"> & { audit_id: string })[];
      try {
        rows = await forTenant(ctx, async (db) => (await db.query(LIST_SQL, [ctx.orgId, days, action ?? null, cursor ?? null, limit + 1])).rows);
      } catch (error) {
        return databaseErrorResult(error);
      }
      const page = rows.slice(0, limit);
      const nextCursor = rows.length > limit ? (page.at(-1)?.audit_id ?? null) : null;

      // Current names of this company's members, for the people on this page.
      const names = await memberNames(ctx.orgId, page.map((r) => r.actor));

      const entries = page.map(({ audit_id: _id, ...row }) => ({ ...row, actor_name: names.get(row.actor) ?? null }));
      const text =
        entries.length === 0
          ? `No audit entries in the last ${days} day(s)${action ? ` for ${action}` : ""}.`
          : `${entries.length} audit entr${entries.length === 1 ? "y" : "ies"}, newest first:\n\n` +
            textTable(entries.map((e) => ({ at: e.at, who: e.actor_name ?? e.actor, action: e.action, outcome: e.outcome, ms: e.duration_ms }))) +
            (nextCursor ? "\n\nOlder entries: pass next_cursor as cursor." : "");
      return markUntrusted(
        { content: [{ type: "text", text }], structuredContent: { entries, next_cursor: nextCursor } },
        entries.some((e) => e.actor_name !== null) ? ["display names"] : [],
      );
    },
  );
}
