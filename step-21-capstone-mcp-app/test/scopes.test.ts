// Scopes per tool, clear 401 and 403 answers, and no token passed on.
//
//   - Discovery and the 401 name Stockroom's three scopes, so a client knows
//     what to ask for, and tokens carry them.
//   - Every tool declares its scope: a token without it gets 403
//     insufficient_scope naming that scope, before the tool runs. The table
//     below is the specification; a tool added without a scope fails here.
//   - A scope never replaces the role: staff whose token carries company:admin
//     are still refused by the role check.
//   - No file in src passes the user's token on to anything else.

import { describe, expect, it } from "vitest";
import { COMPANY_ADMIN, INVENTORY_READ, INVENTORY_WRITE, STOCKROOM_SCOPES } from "../src/auth/scopes";
import { authorize, BASE, Browser, call, connectMemberOf, connectNewUser, jwtPayload, pkce, registerClient, signUp } from "./helpers/oauth";
import { rpc } from "./helpers/rpc";

// The scope each tool needs. Written out here on purpose: it is the contract
// the tools must keep, not a copy of what they happen to do.
const TOOL_SCOPES: Record<string, string> = {
  // Read the company's data.
  whoami: INVENTORY_READ,
  get_company_settings: INVENTORY_READ,
  list_stock: INVENTORY_READ,
  open_reorder_form: INVENTORY_READ,
  get_reorder_review: INVENTORY_READ,
  show_inventory_dashboard: INVENTORY_READ,
  get_product: INVENTORY_READ,
  list_suppliers: INVENTORY_READ,
  list_purchase_orders: INVENTORY_READ,
  get_purchase_order: INVENTORY_READ,
  // Record the day's work.
  record_stock_movement: INVENTORY_WRITE,
  create_purchase_order: INVENTORY_WRITE,
  mark_purchase_order_sent: INVENTORY_WRITE,
  receive_purchase_order: INVENTORY_WRITE,
  // Run the company (managers only, by role as well).
  list_company_members: COMPANY_ADMIN,
  invite_member: COMPANY_ADMIN,
  remove_member: COMPANY_ADMIN,
  update_company_settings: COMPANY_ADMIN,
  list_audit_log: COMPANY_ADMIN,
  approve_purchase_order: COMPANY_ADMIN,
  cancel_purchase_order: COMPANY_ADMIN,
  correct_stock: COMPANY_ADMIN,
  save_product: COMPANY_ADMIN,
  save_supplier: COMPANY_ADMIN,
  import_list: COMPANY_ADMIN,
  update_reorder_rules: COMPANY_ADMIN,
};

// Tokens with fewer scopes than Claude and ChatGPT ask for.
const NO_STOCKROOM_SCOPES = "openid offline_access";
const READ_ONLY = `openid offline_access ${INVENTORY_READ}`;

const tokenWith = async (scope: string) => (await connectNewUser(undefined, scope)).accessToken;
const callTool = (token: string, name: string, args: Record<string, unknown> = {}) =>
  rpc(token, "tools/call", { name, arguments: args });

function expectScopeChallenge(answer: { status: number; challenge?: string }, scope: string, label = scope) {
  expect({ label, status: answer.status }).toEqual({ label, status: 403 });
  expect(answer.challenge, label).toContain('error="insufficient_scope"');
  expect(answer.challenge, label).toContain(`scope="${scope}"`);
  // Where the client asks for the missing scope.
  expect(answer.challenge, label).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
}

describe("clients learn the scopes, and tokens carry them", () => {
  it("lists the three Stockroom scopes in the protected resource metadata", async () => {
    const response = await call("/.well-known/oauth-protected-resource/mcp");
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as { scopes_supported?: string[] };
    expect(metadata.scopes_supported).toEqual(expect.arrayContaining([...STOCKROOM_SCOPES]));
  });

  it("names the scopes to ask for in the 401 to a request with no token", async () => {
    const response = await call("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(`scope="offline_access ${STOCKROOM_SCOPES.join(" ")}"`);
  });

  it("issues a 15-minute access token carrying the scopes that were approved", async () => {
    const claims = jwtPayload(await tokenWith(`openid offline_access ${STOCKROOM_SCOPES.join(" ")}`));
    expect(String(claims.scope).split(" ")).toEqual(expect.arrayContaining([...STOCKROOM_SCOPES]));
    expect(Number(claims.exp) - Number(claims.iat)).toBe(15 * 60);
  });

  it("tells the person on the consent page what each scope allows, not just 'read'", async () => {
    const browser = new Browser();
    await signUp(browser, `consent-${crypto.randomUUID()}@example.com`);
    const { challenge } = await pkce();
    const consentUrl = await authorize(browser, await registerClient(), challenge);
    const html = await (await browser.send(consentUrl.pathname + consentUrl.search, { headers: { accept: "text/html" } })).text();
    expect(html).toContain("Read your company&#39;s inventory");
    expect(html).toContain("Record stock movements and raise purchase orders");
    expect(html).toContain("Manage your company");
    expect(html).not.toContain("will be able to read your company");
  });
});

describe("every tool declares its scope (requireScopes)", () => {
  it("lists exactly the tools in the table above: a new tool must be given a scope here", async () => {
    const token = await tokenWith(NO_STOCKROOM_SCOPES);
    // Listing tools only describes the server, so it needs no scope.
    const listed = await rpc(token, "tools/list", {});
    expect(listed.status).toBe(200);
    const names = (listed.result?.tools as { name: string }[]).map((tool) => tool.name).sort();
    expect(names).toEqual(Object.keys(TOOL_SCOPES).sort());
  });

  it("refuses every tool with 403 insufficient_scope, naming its scope, when the token has none of ours", async () => {
    const token = await tokenWith(NO_STOCKROOM_SCOPES);
    for (const [tool, scope] of Object.entries(TOOL_SCOPES)) {
      expectScopeChallenge(await callTool(token, tool), scope, tool);
    }
  });

  it("lets a read-only token read, and refuses it any change", async () => {
    const token = await tokenWith(READ_ONLY);
    const read = await callTool(token, "whoami");
    expect(read.status).toBe(200);
    expect(read.result?.isError).toBeFalsy();

    expectScopeChallenge(await callTool(token, "remove_member", { email: "someone@example.com" }), COMPANY_ADMIN);
    const sale = { kind: "sold", items: [{ product: "HNG-075", quantity: 1 }] };
    expectScopeChallenge(await callTool(token, "record_stock_movement", sale), INVENTORY_WRITE);
  });

  it("still checks the role: staff whose token carries company:admin are refused by the role check", async () => {
    const admin = await connectNewUser();
    const member = await connectMemberOf(admin.orgId);
    expect(String(jwtPayload(member.accessToken).scope)).toContain(COMPANY_ADMIN);

    const answer = await callTool(member.accessToken, "remove_member", { email: "someone@example.com" });
    // Past the scope check (no 403), refused inside the tool by the role.
    expect(answer.status).toBe(200);
    expect(answer.result?.isError).toBe(true);
    expect(JSON.stringify(answer.result?.content)).toContain("only managers");
  });
});

describe("methods that aren't tools need their scope too", () => {
  it("resources/read and the skills answer 403 insufficient_scope to a token with none of ours", async () => {
    const token = await tokenWith(NO_STOCKROOM_SCOPES);
    expectScopeChallenge(await rpc(token, "skills/list", {}), INVENTORY_READ);
    expectScopeChallenge(await rpc(token, "skills/get", { uri: "skill://stockroom/reorder-rules/SKILL.md" }), INVENTORY_READ);
    expectScopeChallenge(await rpc(token, "resources/read", { uri: "ui://stockroom/stock-table.html" }), INVENTORY_READ);
  });
});

describe("no user token is passed on to another service", () => {
  const SOURCES = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

  it("reads the Authorization header in src/index.ts only, to verify it", () => {
    const readers = Object.entries(SOURCES)
      .filter(([, code]) => /headers\.get\(\s*["']authorization["']\s*\)/i.test(code))
      .map(([file]) => file);
    expect(readers).toEqual(["../src/index.ts"]);
  });

  it("never sets an Authorization header on an outgoing request, nor reads the token back out of authInfo", () => {
    const offenders = Object.entries(SOURCES)
      .filter(
        ([, code]) =>
          /headers\.(set|append)\(\s*["']authorization["']/i.test(code) ||
          /["']?\bauthorization["']?\s*:/i.test(code) ||
          /authInfo\??\.token/.test(code),
      )
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });
});
