// Inviting and removing people. Better Auth's organization plugin stores the
// members and invitations; the rules are ours.
//
// We use the plugin's own data layer (getOrgAdapter) and not its
// auth.api.createInvitation and removeMember, because those need a browser
// session, and an MCP call carries only an access token. Its HTTP endpoints
// stay closed (options.ts), except the one our /accept-invite page needs.
//
// The company is always ctx.orgId. The caller has checked that the person is an
// admin, with the role read from the database for this request.

import { env } from "cloudflare:workers";
import type { AuthContext } from "better-auth";
import { getOrgAdapter } from "better-auth/plugins/organization";
import type { Role, TenantContext } from "../tenant/context";
import { getAuth } from "./auth";

const MAX_PENDING_INVITATIONS = 50;

async function organizationData() {
  // The same object at run time. The cast is needed only because Better Auth
  // types an instance's context more narrowly than its own plugin accepts.
  const auth = (await getAuth().$context) as unknown as AuthContext;
  return { users: auth.internalAdapter, company: getOrgAdapter(auth) };
}

export type InviteResult =
  | { ok: true; link: string; expiresAt: string }
  | { ok: false; reason: "already_member" | "too_many_invitations" };

export async function inviteMember(ctx: TenantContext, email: string, role: Role): Promise<InviteResult> {
  const { users, company } = await organizationData();
  const organizationId = ctx.orgId;

  if (await company.findMemberByEmail({ email, organizationId })) return { ok: false, reason: "already_member" };
  // Inviting someone again replaces their old link.
  await cancelInvitations(organizationId, email).run();
  if ((await company.findPendingInvitations({ organizationId })).length >= MAX_PENDING_INVITATIONS) {
    return { ok: false, reason: "too_many_invitations" };
  }

  const inviter = await users.findUserById(ctx.userId);
  if (!inviter) throw new Error("The inviting user no longer exists");
  const invitation = await company.createInvitation({ invitation: { email, role, organizationId, teamIds: [] }, user: inviter });
  return {
    ok: true,
    link: `${env.BETTER_AUTH_URL}/accept-invite?id=${invitation.id}`,
    expiresAt: new Date(invitation.expiresAt).toISOString(),
  };
}

export type RemoveResult = { ok: true } | { ok: false; reason: "not_a_member" | "last_admin" };

export async function removeMember(ctx: TenantContext, email: string): Promise<RemoveResult> {
  const { company } = await organizationData();
  const organizationId = ctx.orgId;

  const member = await company.findMemberByEmail({ email, organizationId });
  if (!member) return { ok: false, reason: "not_a_member" };
  if (member.role === "admin") {
    const admins = await env.AUTH_DB.prepare("SELECT count(*) AS n FROM member WHERE organizationId = ? AND role = 'admin'")
      .bind(organizationId)
      .first<{ n: number }>();
    if ((admins?.n ?? 0) <= 1) return { ok: false, reason: "last_admin" };
  }

  // This alone ends their access: the next call finds no membership
  // (src/tenant/context.ts), even though their token hasn't expired.
  await company.deleteMember({ memberId: member.id, organizationId, userId: member.userId });
  // Then nothing is left to come back with: no new tokens for this company, no
  // remembered consent, and no open invitation.
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare("DELETE FROM oauthRefreshToken WHERE userId = ? AND referenceId = ?").bind(member.userId, organizationId),
    env.AUTH_DB.prepare("DELETE FROM oauthConsent WHERE userId = ? AND referenceId = ?").bind(member.userId, organizationId),
    cancelInvitations(organizationId, email),
  ]);
  return { ok: true };
}

function cancelInvitations(organizationId: string, email: string): D1PreparedStatement {
  return env.AUTH_DB.prepare("UPDATE invitation SET status = 'canceled' WHERE organizationId = ? AND email = ? AND status = 'pending'").bind(
    organizationId,
    email,
  );
}
