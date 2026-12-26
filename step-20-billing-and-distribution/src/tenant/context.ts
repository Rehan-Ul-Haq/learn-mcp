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
//                  a demoted admin loses access on their very next call.
//   tier, database where the company's data lives, from the tenants table in D1.
//                  Only the tenant router (src/db/router.ts) uses them.

import type { AuthInfo } from "@modelcontextprotocol/server";
import { ORG_CLAIM } from "../auth/companies";
import { SHARED_DATABASE } from "../db/databases";

// The verified access token's claims, as requireMcpAuth hands them over.
export type TokenClaims = Record<string, unknown> & { sub?: string; exp?: number };

export const ROLES = ["admin", "member"] as const;
export type Role = (typeof ROLES)[number];

// shared: the company's rows are in the shared database, kept apart by
// row-level security. enterprise: the company has its own database.
export type Tier = "shared" | "enterprise";

export interface TenantContext {
  readonly orgId: string;
  readonly userId: string;
  readonly role: Role;
  readonly tier: Tier;
  // The name of the Hyperdrive binding for the company's database.
  readonly database: string;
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

  const membership = await loadMembership(db, orgId, userId);
  if (membership === null) {
    return { ok: false, reason: "You are no longer a member of the company you connected with. Reconnect to choose a company." };
  }
  const { role, tier, database } = membership;
  if (!isRole(role)) {
    return { ok: false, reason: `Your role in this company ("${role}") has no access to Stockroom sales data.` };
  }

  // Frozen, so no handler can change the company or role for the ones after it.
  return { ok: true, ctx: Object.freeze({ orgId, userId, role, tier, database, clientId }) };
}

// A user's membership of one company, read now from D1: their role (as
// stored, not yet checked against ROLES) and where the company's data lives.
// null when they aren't a member. Never cached: this read is what makes a
// removal or demotion take effect at once. resolveTenant uses it for every
// /mcp request, and the queue consumer (src/imports/consumer.ts) before every
// order it saves, because a queued import can run long after the request that
// started it (step 12).
export interface Membership {
  role: string;
  tier: Tier;
  database: string;
}

export async function loadMembership(db: D1Database, orgId: string, userId: string): Promise<Membership | null> {
  const row = await db
    .prepare(
      `SELECT m.role, t.tier, t.database_binding AS database
         FROM member m LEFT JOIN tenants t ON t.org_id = m.organizationId
        WHERE m.userId = ? AND m.organizationId = ?`,
    )
    .bind(userId, orgId)
    .first<{ role: string; tier: Tier | null; database: string | null }>();
  if (row === null) return null;
  // No row in the tenants table means the shared tier (migrations/0004_tenants.sql).
  return { role: row.role, tier: row.tier ?? "shared", database: row.database ?? SHARED_DATABASE };
}

// Where a company's data lives, whoever is asking. Only for bookkeeping that
// acts for no user: the dead-letter consumer records that an import's rows
// failed, even if the user who started it has since left (step 12).
export async function loadCompanyDatabase(db: D1Database, orgId: string): Promise<string> {
  const row = await db
    .prepare("SELECT database_binding AS database FROM tenants WHERE org_id = ?")
    .bind(orgId)
    .first<{ database: string | null }>();
  return row?.database ?? SHARED_DATABASE;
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
    // Step 16: where a client finds our discovery metadata. The SDK puts it in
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
