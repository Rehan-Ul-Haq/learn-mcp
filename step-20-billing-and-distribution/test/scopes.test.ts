// Step 16, instruction 3 (SECURITY.md R3, R4, R10 and R13): scopes per tool,
// clear 401 and 403 answers, and no token passed on.
//
//   - Discovery and the 401 name Stockroom's three scopes, so a client knows
//     what to ask for, and tokens carry them.
//   - Every tool declares its scope: a token without it gets 403
//     insufficient_scope naming that scope, before the tool runs. The table
//     below is the specification; a tool added without a scope fails here.
//   - Methods that aren't tools (widgets, skills, tasks, events) are checked
//     the same way, in src/index.ts.
//   - A scope never replaces the role: a member whose token carries
//     company:admin is still refused by the role check.
//   - No file in src passes the user's token on to anything else.

import { describe, expect, it } from "vitest";
import { COMPANY_ADMIN, SALES_READ, SALES_WRITE, STOCKROOM_SCOPES } from "../src/auth/scopes";
import { ORDERS_TABLE_URI } from "../src/widgets/uris";
import { authorize, BASE, Browser, call, connectMemberOf, connectNewUser, jwtPayload, pkce, registerClient, signUp } from "./helpers/oauth";
import { rpc } from "./helpers/tasks";
import { testWebhookSecret } from "./helpers/webhooks";

// The scope each tool needs. Written out here on purpose: it is the contract
// the tools must keep, not a copy of what they happen to do.
const TOOL_SCOPES: Record<string, string> = {
  // Read the company's data.
  whoami: SALES_READ,
  list_my_companies: SALES_READ,
  get_company_settings: SALES_READ,
  describe_schema: SALES_READ,
  answer_business_question: SALES_READ,
  list_orders: SALES_READ,
  get_sales_summary: SALES_READ,
  show_dashboard: SALES_READ, // step 19
  get_my_plan: SALES_READ, // step 20
  search_sales_policy: SALES_READ,
  find_products: SALES_READ,
  open_order_form: SALES_READ,
  view_draft: SALES_READ,
  get_import_status: SALES_READ,
  get_report_status: SALES_READ,
  list_recent_events: SALES_READ,
  // Change sales data in the person's name.
  create_order: SALES_WRITE,
  add_to_draft: SALES_WRITE,
  remove_from_draft: SALES_WRITE,
  clear_draft: SALES_WRITE,
  submit_draft: SALES_WRITE,
  generate_sales_report: SALES_WRITE,
  // Run the company (admins only, by role as well).
  list_company_members: COMPANY_ADMIN,
  invite_member: COMPANY_ADMIN,
  remove_member: COMPANY_ADMIN,
  update_company_settings: COMPANY_ADMIN,
  add_policy_document: COMPANY_ADMIN,
  bulk_import_orders: COMPANY_ADMIN,
  approve_report: COMPANY_ADMIN,
  update_company_playbook: COMPANY_ADMIN,
  list_audit_log: COMPANY_ADMIN, // step 16, instruction 6
  upgrade_plan: COMPANY_ADMIN, // step 20
};

// Tokens with fewer scopes than Claude and ChatGPT ask for.
const NO_STOCKROOM_SCOPES = "openid offline_access";
const READ_ONLY = `openid offline_access ${SALES_READ}`;

const tokenWith = async (scope: string) => (await connectNewUser(undefined, scope)).accessToken;
const callTool = (token: string, name: string, args: Record<string, unknown> = {}) =>
  rpc(token, "tools/call", { name, arguments: args }, { tasks: false });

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
    expect(html).toContain("Read your company&#39;s sales data");
    expect(html).toContain("Create orders and draft orders");
    expect(html).toContain("Manage your company");
    expect(html).not.toContain("will be able to read your company");
  });
});

describe("every tool declares its scope (requireScopes)", () => {
  it("lists exactly the tools in the table above: a new tool must be given a scope here", async () => {
    const token = await tokenWith(NO_STOCKROOM_SCOPES);
    // Listing tools only describes the server, so it needs no scope.
    const listed = await rpc(token, "tools/list", {}, { tasks: false });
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

  it("lets a read-only token read, and refuses it a write or an admin action", async () => {
    const token = await tokenWith(READ_ONLY);
    const read = await callTool(token, "whoami");
    expect(read.status).toBe(200);
    expect(read.result?.isError).toBeFalsy();

    expectScopeChallenge(await callTool(token, "clear_draft"), SALES_WRITE);
    expectScopeChallenge(await callTool(token, "remove_member", { email: "someone@example.com" }), COMPANY_ADMIN);
  });

  it("still checks the role: a member whose token carries company:admin is refused by the admin check", async () => {
    const admin = await connectNewUser();
    const member = await connectMemberOf(admin.orgId);
    expect(String(jwtPayload(member.accessToken).scope)).toContain(COMPANY_ADMIN);

    const answer = await callTool(member.accessToken, "remove_member", { email: "someone@example.com" });
    // Past the scope check (no 403), refused inside the tool by the role.
    expect(answer.status).toBe(200);
    expect(answer.result?.isError).toBe(true);
    expect(JSON.stringify(answer.result?.content)).toContain("only company admins");
  });
});

describe("methods that aren't tools need their scope too", () => {
  it.each([
    ["resources/read", { uri: ORDERS_TABLE_URI }, SALES_READ],
    ["tasks/get", { taskId: crypto.randomUUID() }, SALES_READ],
    ["events/poll", { name: "order.created", arguments: {}, cursor: "0" }, SALES_READ],
    ["events/subscribe", { name: "order.created", arguments: {} }, COMPANY_ADMIN],
  ])("%s answers 403 insufficient_scope to a token with none of ours", async (method, params, scope) => {
    const token = await tokenWith(NO_STOCKROOM_SCOPES);
    expectScopeChallenge(await rpc(token, method, params), scope, method);
  });

  it("refuses a read-only token the methods that change things", async () => {
    const token = await tokenWith(READ_ONLY);
    expectScopeChallenge(await rpc(token, "tasks/update", { taskId: crypto.randomUUID(), inputResponses: {} }), SALES_WRITE);
    expectScopeChallenge(await rpc(token, "events/subscribe", { name: "order.created", arguments: {} }), COMPANY_ADMIN);
  });

  it("lets only an admin subscribe a webhook, even when a member's token carries company:admin (R3)", async () => {
    const admin = await connectNewUser();
    const member = await connectMemberOf(admin.orgId);
    const answer = await rpc(member.accessToken, "events/subscribe", {
      name: "order.created",
      arguments: {},
      delivery: { mode: "webhook", url: "https://hooks.example.com/stockroom", secret: testWebhookSecret() },
    });
    expect(answer.status).toBe(200);
    expect(answer.error?.message).toContain("Only a company admin can subscribe a webhook");
  });
});

describe("no user token is passed on to another service (R13)", () => {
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
