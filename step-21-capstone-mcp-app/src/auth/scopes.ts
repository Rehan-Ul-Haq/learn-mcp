// Stockroom Inventory's OAuth scopes: what an AI app may do with a token.
//
// A scope limits the APP, not the person. The token's scopes say which kinds
// of call the connected app may make; the person's role in the company (read
// from D1 on every request, src/tenant/context.ts) still decides what that
// person may do. A manager's tool needs BOTH: the company:admin scope on the
// token, checked here before the tool runs, and the manager role in the
// database, checked inside the tool (src/tools/manager-only.ts). Neither check
// replaces the other: a staff member's token can carry company:admin (the app
// asked for it at connect) and still be refused by the role check, and a
// manager's token without company:admin is refused before the role is read.
//
// Apps ask for all three when they connect: Claude and ChatGPT then work
// without asking the person again mid-conversation ("step-up"), which not
// every client does yet.

import type { JSONRPCRequest } from "@modelcontextprotocol/server";
import { requireScopes, type ScopeChallengeHandler } from "@modelcontextprotocol/server";

// Read the company's inventory: stock, products, suppliers, orders, settings.
export const INVENTORY_READ = "inventory:read";
// Change it in the person's name: stock movements and purchase orders.
export const INVENTORY_WRITE = "inventory:write";
// Run the company: members, settings and the audit log. Managers only, by role.
export const COMPANY_ADMIN = "company:admin";

export const STOCKROOM_SCOPES = [INVENTORY_READ, INVENTORY_WRITE, COMPANY_ADMIN] as const;

// What each tool declares as its `scopeChallenge`. requireScopes comes from
// MCP SDK v2: before the tool's handler runs, the SDK compares the token's
// scopes (authInfo.scopes, filled from the token's `scope` claim in
// src/tenant/context.ts) with this list. If one is missing, the call never
// reaches the tool: the SDK answers HTTP 403 with
//   WWW-Authenticate: Bearer error="insufficient_scope", scope="inventory:write", resource_metadata="..."
// so the client knows exactly which scope to ask the person for.
export const needs = {
  read: requireScopes(INVENTORY_READ),
  write: requireScopes(INVENTORY_WRITE),
  admin: requireScopes(COMPANY_ADMIN),
} satisfies Record<string, ScopeChallengeHandler>;

// The same, for the tools that show a widget. registerAppTool (from
// @modelcontextprotocol/ext-apps 2.2.0) hands its whole config to
// server.registerTool, scopeChallenge included, but its config type doesn't
// list that field yet. Spreading it in, `...appToolScope(needs.read)`, keeps
// the value typed without a cast.
export function appToolScope(handler: ScopeChallengeHandler): { scopeChallenge: ScopeChallengeHandler } {
  return { scopeChallenge: handler };
}

// Methods that aren't tools have no scopeChallenge hook in the SDK, so
// src/index.ts checks them against this table before the request reaches
// the server. A method not listed (tools/list, resources/list, server/discover,
// ping, ...) only describes the server and needs no scope; tools/call is
// checked per tool by the SDK, with the handlers above.
const METHOD_SCOPES: Record<string, string> = {
  "resources/read": INVENTORY_READ, // the screens (ui://) and the skills' files (skill://)
  "skills/list": INVENTORY_READ,
  "skills/get": INVENTORY_READ,
};

// The scope a non-tool method needs, or undefined if it needs none.
export function methodScope(method: string): string | undefined {
  return METHOD_SCOPES[method];
}

// Checks one JSON-RPC request against the method table, with the same
// requireScopes check the tools use. Returns the missing scope, or undefined.
export async function missingMethodScope(request: JSONRPCRequest, grantedScopes: readonly string[]): Promise<string | undefined> {
  const scope = methodScope(request.method);
  if (scope === undefined) return undefined;
  const challenge = await requireScopes(scope)({
    request,
    // Only the scopes matter to requireScopes; the rest of AuthInfo is unused.
    authInfo: { token: "", clientId: "", scopes: [...grantedScopes] },
  });
  return challenge === undefined ? undefined : scope;
}
