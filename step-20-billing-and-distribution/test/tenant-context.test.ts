// The tenant context decides who may do what, for which company. These tests
// try to get round it, with real tokens from the real sign-in flow. None of
// them needs Neon: every refused call must stop before any sales data is read.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { resolveTenant } from "../src/tenant/context";
import { BASE, call, connectMemberOf, connectNewUser, jwtPayload, mcpClient } from "./helpers/oauth";

const textOf = (result: { content?: unknown }) => JSON.stringify(result.content);

// Valid arguments for every tool, so a refusal below can only be about the
// extra argument. A new tool must be added here, or the test fails.
const VALID_ARGUMENTS: Record<string, Record<string, unknown>> = {
  whoami: {},
  list_company_members: {},
  list_my_companies: {},
  list_audit_log: {}, // step 16
  get_company_settings: {},
  update_company_settings: { currency: "USD" },
  update_company_playbook: { monthly_target: 1000, product_terms: "", signoff_steps: [] },
  invite_member: { email: "someone@example.com" },
  remove_member: { email: "someone@example.com" },
  describe_schema: {},
  answer_business_question: { question: "monthly_revenue" },
  list_orders: {},
  get_sales_summary: { group_by: "month" },
  show_dashboard: { period: "last_month", parts: [{ type: "kpi" }] }, // step 19
  create_order: { customer: "Someone", items: [{ product: "Something", quantity: 1 }] },
  search_sales_policy: { question: "Can I give a new customer a discount?" },
  find_products: { description: "soap for washing pots and pans" },
  add_policy_document: { document_id: "test-document", text: "# Test\n\n1. A rule." },
  open_order_form: {},
  // Step 11: the draft tools. A company or user argument must be refused
  // before the draft object is even reached.
  add_to_draft: { items: [{ product: "Something", quantity: 1 }] },
  view_draft: {},
  remove_from_draft: { products: ["Something"] },
  clear_draft: {},
  submit_draft: {},
  // Step 12: the bulk import and its status.
  bulk_import_orders: { csv: "order_ref,order_date,customer,product,quantity\nA-1,2025-01-02,Someone,Something,1" },
  get_import_status: {},
  // Step 13: the sales report tools.
  get_report_status: {},
  approve_report: { report_id: "00000000-0000-4000-8000-000000000000" },
  // Step 14: a report for a period, as a task for clients that support Tasks.
  generate_sales_report: { from_month: "2024-01", to_month: "2024-06" },
  // Step 20: the company's plan.
  get_my_plan: {},
  upgrade_plan: { plan: "pro" },
  // Step 15: the events fallback.
  list_recent_events: {},
};

describe("resolveTenant", () => {
  it("takes the user and company from the token, the role from the database, and can't be changed", async () => {
    const ana = await connectNewUser();
    const bilal = await connectMemberOf(ana.orgId);
    const result = await resolveTenant(env.AUTH_DB, jwtPayload(bilal.accessToken));
    if (!result.ok) throw new Error(result.reason);
    expect(result.ctx).toMatchObject({ orgId: ana.orgId, userId: bilal.userId, role: "member", tier: "shared" });
    expect(() => Object.assign(result.ctx, { role: "admin" })).toThrow(TypeError);
  });

  it("refuses a token with no company", async () => {
    const { accessToken } = await connectNewUser();
    const { org_id: _removed, ...claims } = jwtPayload(accessToken);
    expect(await resolveTenant(env.AUTH_DB, claims)).toMatchObject({ ok: false });
  });
});

describe("a removed member", () => {
  it("is refused on the next call, and isn't moved to another company they belong to", async () => {
    const ana = await connectNewUser();
    const bilal = await connectMemberOf(ana.orgId); // also has a personal company
    const listTools = () =>
      call("/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bilal.accessToken}`,
          host: new URL(BASE).host, // without it, the MCP handler answers 403 for its own reasons
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
    expect((await listTools()).status).toBe(200); // the control: allowed until removed

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(bilal.userId, ana.orgId).run();
    const response = await listTools();
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("no longer a member");
  });
});

describe("a demoted admin", () => {
  it("can't use an admin tool on the next call, with the same token and connection", async () => {
    const ana = await connectNewUser();
    const client = await mcpClient(ana.accessToken);
    try {
      const before = await client.callTool({ name: "list_company_members", arguments: {} });
      expect(before.isError).toBeFalsy();

      await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?")
        .bind(ana.userId, ana.orgId)
        .run();
      const after = await client.callTool({ name: "list_company_members", arguments: {} });
      expect(after.isError).toBe(true);
      expect(after.structuredContent).toBeUndefined();
      expect(textOf(after)).toContain("Forbidden (403)");
    } finally {
      await client.close();
    }
  });
});

describe("a tool argument that names another company", () => {
  it("is refused by every tool", async () => {
    const ana = await connectNewUser();
    const other = await connectNewUser();
    const client = await mcpClient(ana.accessToken);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(VALID_ARGUMENTS).sort());

      for (const { name } of tools) {
        for (const [argument, value] of [["org_id", other.orgId], ["user_id", other.userId]]) {
          // A refusal may arrive as an error result or as a protocol error.
          const answer = await client
            .callTool({ name, arguments: { ...VALID_ARGUMENTS[name], [argument]: value } })
            .then((result) => ({ refused: result.isError === true, text: textOf(result) }))
            .catch((error: unknown) => ({ refused: true, text: String(error) }));
          expect(answer.refused, `${name} with ${argument}`).toBe(true);
          // Refused because of this argument, not for some other reason.
          expect(answer.text, `${name} with ${argument}`).toContain(argument);
        }
      }
    } finally {
      await client.close();
    }
  });

  it("isn't offered by any tool's input schema, at any depth", async () => {
    const { accessToken } = await connectNewUser();
    const client = await mcpClient(accessToken);
    try {
      const { tools } = await client.listTools();
      for (const tool of tools) {
        const named = propertyNames(tool.inputSchema).filter((p) => /^(org|organi[sz]ation|company|tenant|user|member)(_?id)?$/i.test(p));
        expect(named, tool.name).toEqual([]);
      }
    } finally {
      await client.close();
    }
  });
});

// Every property name in a JSON Schema, including nested objects and arrays.
function propertyNames(schema: unknown): string[] {
  if (typeof schema !== "object" || schema === null) return [];
  const own = "properties" in schema && schema.properties ? Object.keys(schema.properties) : [];
  return [...own, ...Object.values(schema).flatMap(propertyNames)];
}
