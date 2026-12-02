// Who is calling, for one /mcp request.
//
// Built from two sources, each trusted for one thing:
// - the verified access token says WHO the user is (sub) and WHICH company
//   they chose when they connected (org_id). Both were sealed into the token
//   by our own authorization server, and the signature proves nobody changed
//   them since.
// - the member table in D1 says WHAT they may do there (their role), looked up
//   on every request, so removing someone or changing their role takes effect
//   on their very next call, not when their token expires.
// Nothing here ever comes from a tool argument.

import type { AuthInfo } from "@modelcontextprotocol/server";
import { ORG_CLAIM } from "./companies";

// The verified access token's claims, as requireMcpAuth hands them over.
export type TokenClaims = Record<string, unknown> & { sub?: string; exp?: number };

export const ROLES = ["admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export interface Identity {
  userId: string;
  orgId: string;
  role: Role;
  // The AI app the user connected (its CIMD URL or DCR client ID), for logs.
  clientId: string;
}

// The result of checking a verified token against the database: an identity,
// or the reason there is none.
export type IdentityResult = { ok: true; identity: Identity } | { ok: false; reason: string };

export async function resolveIdentity(db: D1Database, claims: TokenClaims): Promise<IdentityResult> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  const clientId = claims.azp ?? claims.client_id;
  if (typeof userId !== "string" || typeof orgId !== "string" || typeof clientId !== "string") {
    return { ok: false, reason: "The access token is missing the user, company or client." };
  }

  // The current role, from the database, on every request.
  const row = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (row === null) {
    return { ok: false, reason: "You are no longer a member of the company you connected with. Reconnect to choose a company." };
  }
  if (!isRole(row.role)) {
    return { ok: false, reason: `Your role in this company ("${row.role}") has no access to Stockroom sales data.` };
  }

  return { ok: true, identity: { userId, orgId, role: row.role, clientId } };
}

function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

// Our signing keys can sign more than one kind of JWT (an OpenID Connect ID
// token, for example). requireMcpAuth checks the signature, issuer, audience
// and expiry, but not which kind of token it is. RFC 9068 says a resource
// server must also check that the token's header says "at+jwt" (an access
// token), so a different kind of token signed by the same keys can never be
// used as one. The signature has already been checked when this runs, so
// reading the header is safe.
export function isAccessTokenType(token: string): boolean {
  try {
    const header = JSON.parse(atob(token.split(".")[0].replaceAll("-", "+").replaceAll("_", "/"))) as { typ?: unknown };
    const typ = typeof header.typ === "string" ? header.typ.toLowerCase() : "";
    return typ === "at+jwt" || typ === "application/at+jwt";
  } catch {
    return false;
  }
}

// The MCP SDK passes an AuthInfo from the HTTP handler to the server factory.
// We carry the identity in its `extra` field; these two helpers are the only
// code that puts it there and takes it out.
export function toAuthInfo(identity: Identity, token: string, claims: TokenClaims): AuthInfo {
  return {
    token,
    clientId: identity.clientId,
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
    expiresAt: claims.exp,
    extra: { identity },
  };
}

export function identityFrom(authInfo: AuthInfo | undefined): Identity {
  const identity = authInfo?.extra?.identity as Identity | undefined;
  // Every /mcp request passes through requireMcpAuth first (index.ts), so a
  // missing identity is a wiring bug, never a normal case: fail loudly.
  if (!identity) throw new Error("No verified identity for this MCP request");
  return identity;
}
