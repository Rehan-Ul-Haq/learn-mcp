// The tenant context: who is calling, and for which company, for one /mcp
// request. index.ts resolves it once, after the token check, and createServer()
// hands the same object to every tool (and to any resource or prompt added
// later). Nothing in it ever comes from a tool argument, a header or the model.
//
//   orgId, userId  from the verified access token. The user picked the company
//                  when they connected, and a token speaks for that one company
//                  for its whole life. Working in another company means
//                  reconnecting.
//   role           from the member table in D1, read on every request. Being a
//                  member decides WHICH company's data a call may touch; the
//                  role decides WHAT the call may do there. Because both are
//                  read now, not when the token was made, a removed member or
//                  a demoted manager loses access on their very next call.

import type { AuthInfo } from "@modelcontextprotocol/server";
import { ORG_CLAIM } from "../auth/companies";

// The verified access token's claims, as requireMcpAuth hands them over.
export type TokenClaims = Record<string, unknown> & { sub?: string; exp?: number };

// staff    see stock, record movements, raise orders, mark them sent, receive them
// manager  all of that, and approve, correct, import, and change the company
export const ROLES = ["manager", "staff"] as const;
export type Role = (typeof ROLES)[number];

export interface TenantContext {
  readonly orgId: string;
  readonly userId: string;
  readonly role: Role;
  // The AI app the user connected (its CIMD URL or DCR client ID), for logs.
  readonly clientId: string;
}

// The result of checking a verified token against the database: a context,
// or the reason there is none.
export type TenantResult = { ok: true; ctx: TenantContext } | { ok: false; reason: string };

export async function resolveTenant(db: D1Database, claims: TokenClaims): Promise<TenantResult> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  const clientId = claims.azp ?? claims.client_id;
  if (typeof userId !== "string" || typeof orgId !== "string" || typeof clientId !== "string") {
    return { ok: false, reason: "The access token is missing the user, company or client." };
  }

  const role = await loadRole(db, orgId, userId);
  if (role === null) {
    return { ok: false, reason: "You are no longer a member of the company you connected with. Reconnect to choose a company." };
  }
  if (!isRole(role)) {
    return { ok: false, reason: `Your role in this company ("${role}") has no access to Stockroom Inventory.` };
  }

  // Frozen, so no handler can change the company or role for the ones after it.
  return { ok: true, ctx: Object.freeze({ orgId, userId, role, clientId }) };
}

// A user's role in one company, as stored (not yet checked against ROLES), or
// null when they aren't in it. Read from D1 now and never cached: this read is
// what makes a removal or demotion take effect at once. Work that runs later
// than the request that started it must call this again before it acts.
export async function loadRole(db: D1Database, orgId: string, userId: string): Promise<string | null> {
  return db.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?").bind(userId, orgId).first<string>("role");
}

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

// The MCP SDK passes an AuthInfo from the HTTP handler to the server factory.
// We carry the context in its `extra` field; these two helpers are the only
// code that puts it there and takes it out.
export function toAuthInfo(ctx: TenantContext, token: string, claims: TokenClaims, resourceMetadataUrl: string): AuthInfo {
  return {
    token,
    clientId: ctx.clientId,
    // The token's scopes (src/auth/scopes.ts). requireScopes reads them here
    // before each tool runs.
    scopes: tokenScopes(claims),
    expiresAt: claims.exp,
    // Where a client finds our discovery metadata. The SDK puts it in
    // its 403 insufficient_scope answer, so the client knows where to ask for
    // the missing scope.
    resourceMetadataUrl,
    extra: { tenant: ctx },
  };
}

// The scopes the token was issued with: its space-separated `scope` claim.
export function tokenScopes(claims: TokenClaims): string[] {
  return typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];
}

export function tenantFrom(authInfo: AuthInfo | undefined): TenantContext {
  const ctx = authInfo?.extra?.tenant as TenantContext | undefined;
  // Every /mcp request passes through requireMcpAuth first (index.ts), so a
  // missing context is a wiring bug, never a normal case: fail loudly.
  if (!ctx) throw new Error("No verified tenant context for this MCP request");
  return ctx;
}
