import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { inviteMember, removeMember } from "../auth/members";
import { ROLES, type TenantContext } from "../tenant/context";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import { refuseUnlessAdmin } from "./admin-only";
import { needs } from "../auth/scopes";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";

// Both tools name a person by email, within the admin's own company. Neither
// takes a company or a user ID. The rules are in src/auth/members.ts.
//
// Both start with the per-user write limit (step 11), before the admin check,
// so even a refused member's calls count and nothing runs unmetered.

const email = z.email().max(254).toLowerCase();

export function registerManageMembers(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "invite_member",
    {
      // Step 16: the token must carry company:admin (src/auth/scopes.ts).
      scopeChallenge: needs.admin,
      title: "Invite someone to the company",
      description:
        "Invite a person to the user's company, by email. It returns a private link, and doesn't send any email: tell the admin to " +
        "send the link to that person only. The link works once, for that email address, for 48 hours. Inviting someone again " +
        "replaces their old link. Only company admins may use this; for anyone else it returns a 'Forbidden (403)' error, which " +
        "you should explain rather than retry. Confirm the email and role with the user first. Inviting an admin needs the user's " +
        `confirmation: ${CONFIRMATION_NOTE} ` +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({
        email: email.describe("The person's email address."),
        role: z.enum(ROLES).default("member").describe("member (the default), or admin, who can also manage people and settings."),
        confirmation: confirmationArgument,
      }),
      outputSchema: z.object({ email: z.string(), role: z.enum(ROLES), invite_link: z.string(), expires_at: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ email, role, confirmation }, call) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      const refused = refuseUnlessAdmin(ctx, "invite people");
      if (refused) return refused;
      // Step 16 (SECURITY.md R5): making someone an admin gives them every
      // admin tool, so the person confirms by typing the invitee's email.
      // A member invite replaces nothing and asks nothing.
      if (role === "admin") {
        const confirmed = await confirmAction(
          ctx,
          {
            tool: "invite_member",
            args: { email, role },
            action: `Invite ${email} as an ADMIN of your company: once they accept, they can manage people, settings, imports and reports.`,
            typeThis: email,
          },
          call,
          confirmation,
        );
        if (!confirmed.confirmed) return confirmed.result;
      }
      const result = await inviteMember(ctx, email, role);
      if (!result.ok) {
        return problem(
          result.reason === "already_member"
            ? `${email} is already in your company.`
            : "Your company has too many open invitations. Wait for some to be accepted or to expire.",
        );
      }
      return {
        content: [
          {
            type: "text",
            text: `Invited ${email} as ${role}. Send this link to them only (it works once, until ${result.expiresAt}):\n${result.link}`,
          },
        ],
        structuredContent: { email, role, invite_link: result.link, expires_at: result.expiresAt },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      // Step 16: the token must carry company:admin (src/auth/scopes.ts).
      scopeChallenge: needs.admin,
      title: "Remove someone from the company",
      description:
        "Remove a person from the user's company, by email. They lose access immediately, on their next request. Their orders and " +
        "other company data stay. The last admin can't be removed. Only company admins may use this; for anyone else it returns a " +
        "'Forbidden (403)' error, which you should explain rather than retry. " +
        `${CONFIRMATION_NOTE} ` +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({ email: email.describe("The email address of the person to remove."), confirmation: confirmationArgument }),
      outputSchema: z.object({ removed: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ email, confirmation }, call) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      const refused = refuseUnlessAdmin(ctx, "remove people");
      if (refused) return refused;
      // Step 16 (SECURITY.md R2): the person types the email to confirm.
      const confirmed = await confirmAction(
        ctx,
        {
          tool: "remove_member",
          args: { email },
          action: `Remove ${email} from your company: they lose access at once, on their next request. Their orders and other company data stay.`,
          typeThis: email,
        },
        call,
        confirmation,
      );
      if (!confirmed.confirmed) return confirmed.result;
      const result = await removeMember(ctx, email);
      if (!result.ok) {
        return problem(
          result.reason === "last_admin"
            ? `${email} is your company's only admin, so they can't be removed. Make someone else an admin first.`
            : // The same for a stranger and for someone in another company.
              `Nobody in your company has the email ${email}.`,
        );
      }
      return {
        content: [{ type: "text", text: `Removed ${email}. They have no access to the company from now on.` }],
        structuredContent: { removed: email },
      };
    },
  );
}

function problem(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}
