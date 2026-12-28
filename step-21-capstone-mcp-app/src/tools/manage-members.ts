import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { inviteMember, removeMember } from "../auth/members";
import { ROLES, type TenantContext } from "../tenant/context";
import { MANAGERS_ONLY, refuseUnlessManager } from "./manager-only";
import { needs } from "../auth/scopes";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";

// Both tools name a person by email, within the manager's own company. Neither
// takes a company or a user ID. The rules are in src/auth/members.ts.

const email = z.email().max(254).toLowerCase();

export function registerManageMembers(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "invite_member",
    {
      scopeChallenge: needs.admin,
      title: "Invite someone to the company",
      description:
        "Invite a person to the user's company, by email. It returns a private link, and doesn't send any email: tell the manager to " +
        "send the link to that person only. The link works once, for that email address, for 48 hours. Inviting someone again " +
        `replaces their old link. ${MANAGERS_ONLY} When the user asks to add someone and gives their email, invite them straight away, as staff unless they said manager. ` +
        `Inviting a manager needs the user's confirmation: ${CONFIRMATION_NOTE}`,
      inputSchema: z.strictObject({
        email: email.describe("The person's email address."),
        role: z.enum(ROLES).default("staff").describe("staff (the default), or manager, who can also approve orders and manage people and settings."),
        confirmation: confirmationArgument,
      }),
      outputSchema: z.object({ email: z.string(), role: z.enum(ROLES), invite_link: z.string(), expires_at: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ email, role, confirmation }, call) => {
      const refused = refuseUnlessManager(ctx, "invite people");
      if (refused) return refused;
      // Making someone a manager gives them every manager's tool, approving
      // orders included, so the person confirms by typing the invitee's email.
      // Inviting staff replaces nothing and asks nothing.
      if (role === "manager") {
        const confirmed = await confirmAction(
          ctx,
          {
            tool: "invite_member",
            args: { email, role },
            action: `Invite ${email} as a MANAGER of your company: once they accept, they can approve orders and manage people and settings.`,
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
      scopeChallenge: needs.admin,
      title: "Remove someone from the company",
      description:
        "Remove a person from the user's company, by email. They lose access immediately, on their next request. What they " +
        `recorded stays. The last manager can't be removed. ${MANAGERS_ONLY} ${CONFIRMATION_NOTE}`,
      inputSchema: z.strictObject({ email: email.describe("The email address of the person to remove."), confirmation: confirmationArgument }),
      outputSchema: z.object({ removed: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ email, confirmation }, call) => {
      const refused = refuseUnlessManager(ctx, "remove people");
      if (refused) return refused;
      const confirmed = await confirmAction(
        ctx,
        {
          tool: "remove_member",
          args: { email },
          action: `Remove ${email} from your company: they lose access at once, on their next request. What they recorded stays.`,
          typeThis: email,
        },
        call,
        confirmation,
      );
      if (!confirmed.confirmed) return confirmed.result;
      const result = await removeMember(ctx, email);
      if (!result.ok) {
        return problem(
          result.reason === "last_manager"
            ? `${email} is your company's only manager, so they can't be removed. Invite another manager first.`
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
