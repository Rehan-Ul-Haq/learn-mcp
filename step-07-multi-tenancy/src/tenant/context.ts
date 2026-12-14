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

  // Never cached: this read is what makes a removal or demotion immediate.
  const row = await db
    .prepare(
      `SELECT m.role, t.tier, t.database_binding AS database
         FROM member m LEFT JOIN tenants t ON t.org_id = m.organizationId
        WHERE m.userId = ? AND m.organizationId = ?`,
    )
    .bind(userId, orgId)
    .first<{ role: string; tier: Tier | null; database: string | null }>();
  if (row === null) {
    return { ok: false, reason: "You are no longer a member of the company you connected with. Reconnect to choose a company." };
  }
  if (!isRole(row.role)) {
    return { ok: false, reason: `Your role in this company ("${row.role}") has no access to Stockroom sales data.` };
  }

  // No row in the tenants table means the shared tier (migrations/0004_tenants.sql).
  const tier = row.tier ?? "shared";
  const database = row.database ?? SHARED_DATABASE;

  // Frozen, so no handler can change the company or role for the ones after it.
  return { ok: true, ctx: Object.freeze({ orgId, userId, role: row.role, tier, database, clientId }) };
}

function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

// The MCP SDK passes an AuthInfo from the HTTP handler to the server factory.
// We carry the context in its `extra` field; these two helpers are the only
// code that puts it there and takes it out.
export function toAuthInfo(ctx: TenantContext, token: string, claims: TokenClaims): AuthInfo {
  return {
    token,
    clientId: ctx.clientId,
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
    expiresAt: claims.exp,
    extra: { tenant: ctx },
  };
}

export function tenantFrom(authInfo: AuthInfo | undefined): TenantContext {
  const ctx = authInfo?.extra?.tenant as TenantContext | undefined;
  // Every /mcp request passes through requireMcpAuth first (index.ts), so a
  // missing context is a wiring bug, never a normal case: fail loudly.
  if (!ctx) throw new Error("No verified tenant context for this MCP request");
  return ctx;
}
