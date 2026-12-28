// The tenant context decides who may do what, for which company. These tests
// try to get round it, with real tokens from the real sign-in flow. None of
// them needs Neon: every refused call must stop before any business data is read.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { resolveTenant } from "../src/tenant/context";
import { BASE, call, connectMemberOf, connectNewUser, jwtPayload, mcpClient } from "./helpers/oauth";

const textOf = (result: { content?: unknown }) => JSON.stringify(result.content);

// Valid arguments for every tool, so a refusal below can only be about the
// extra argument. A new tool must be added here, or the test fails.
const VALID_ARGUMENTS: Record<string, Record<string, unknown>> = {
  whoami: {},
  get_company_settings: {},
  update_company_settings: { currency: "USD" },
  list_company_members: {},
  invite_member: { email: "someone@example.com" },
  remove_member: { email: "someone@example.com" },
  list_audit_log: {},
  list_stock: {},
  open_reorder_form: {},
  get_reorder_review: {},
  update_reorder_rules: { rules: ["Order on Mondays"] },
  show_inventory_dashboard: { parts: ["overview"] },
  get_product: { product: "HNG-075" },
  record_stock_movement: { kind: "sold", items: [{ product: "HNG-075", quantity: 1 }] },
  correct_stock: { product: "HNG-075", counted: 1, reason: "Counted" },
  save_product: { code: "HNG-075", name: "Hinge", unit: "piece" },
  list_suppliers: {},
  save_supplier: { name: "Someone" },
  list_purchase_orders: {},
  get_purchase_order: { order_no: "PO-261227-AAAAA" },
  create_purchase_order: { supplier: "Someone", items: [{ product: "HNG-075", quantity: 1 }] },
  mark_purchase_order_sent: { order_no: "PO-261227-AAAAA" },
  receive_purchase_order: { order_no: "PO-261227-AAAAA", delivery_ref: "DN-1" },
  approve_purchase_order: { order_no: "PO-261227-AAAAA" },
  cancel_purchase_order: { order_no: "PO-261227-AAAAA", reason: "Mistake" },
  import_list: { list: "stock_count", csv: "code,counted\nHNG-075,1" },
};

describe("resolveTenant", () => {
  it("takes the user and company from the token, the role from the database, and can't be changed", async () => {
    const ana = await connectNewUser();
    const bilal = await connectMemberOf(ana.orgId);
    const result = await resolveTenant(env.AUTH_DB, jwtPayload(bilal.accessToken));
    if (!result.ok) throw new Error(result.reason);
    expect(result.ctx).toMatchObject({ orgId: ana.orgId, userId: bilal.userId, role: "staff" });
    expect(() => Object.assign(result.ctx, { role: "manager" })).toThrow(TypeError);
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
    const bilal = await connectMemberOf(ana.orgId); // also has a company of their own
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

describe("a demoted manager", () => {
  it("can't use a manager's tool on the next call, with the same token and connection", async () => {
    const ana = await connectNewUser();
    const client = await mcpClient(ana.accessToken);
    try {
      const before = await client.callTool({ name: "list_company_members", arguments: {} });
      expect(before.isError).toBeFalsy();

      await env.AUTH_DB.prepare("UPDATE member SET role = 'staff' WHERE userId = ? AND organizationId = ?")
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
