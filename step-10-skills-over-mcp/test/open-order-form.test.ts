// open_order_form, called the way Claude or ChatGPT calls it (real OAuth
// sign-in, real MCP client), against your step-10-dev branch. Nothing here
// writes to Neon.
//
// The expected lists come from the database itself, read as the owner
// (test/helpers/db.ts), so the tool is checked against the truth.

import type { Client } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FORM_CUSTOMERS_SQL, FORM_PRODUCTS_SQL, MAX_FORM_CHOICES } from "../src/sales/catalog";
import type { OrderFormOutput } from "../src/widgets/contracts";
import { withOwnerDb } from "./helpers/db";
import { connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";

const INDUS = "demo_indus_traders";
const MARGALLA = "demo_margalla_supplies";

type Result = Awaited<ReturnType<Client["callTool"]>>;
const textOf = (result: Result) => (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");

// A company's customers and products as the owner sees them, in the tool's order.
async function lists(orgId: string) {
  return withOwnerDb(async (db) => ({
    customers: (await db.query(FORM_CUSTOMERS_SQL, [orgId, MAX_FORM_CHOICES])).rows,
    products: (await db.query(FORM_PRODUCTS_SQL, [orgId, MAX_FORM_CHOICES])).rows,
  }));
}

describe("the fixed SQL", () => {
  it("filters by the company and takes the limit as a parameter", () => {
    expect(FORM_CUSTOMERS_SQL).toContain("WHERE org_id = $1");
    expect(FORM_PRODUCTS_SQL).toContain("WHERE p.org_id = $1");
    expect(FORM_PRODUCTS_SQL).toContain("c.org_id = p.org_id");
    for (const sql of [FORM_CUSTOMERS_SQL, FORM_PRODUCTS_SQL]) expect(sql).toMatch(/LIMIT \$2\s*$/);
  });
});

describe("open_order_form, per company", { timeout: 30_000 }, () => {
  let indus: Client;
  let margalla: Client;
  let newcomer: Client; // a brand-new company with no sales data

  beforeAll(async () => {
    for (const [id, name] of [
      [INDUS, "Indus Traders (demo)"],
      [MARGALLA, "Margalla Supplies (demo)"],
    ]) {
      await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
        .bind(id, name, id.replaceAll("_", "-"), new Date().toISOString())
        .run();
    }
    indus = await mcpClient((await connectMemberOf(INDUS)).accessToken);
    margalla = await mcpClient((await connectMemberOf(MARGALLA)).accessToken);
    newcomer = await mcpClient((await connectNewUser()).accessToken);
  }, 60_000);

  afterAll(async () => {
    await Promise.all([indus, margalla, newcomer].map((c) => c?.close()));
  });

  const open = async (client: Client, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name: "open_order_form", arguments: args });
    return { result, form: result.structuredContent as OrderFormOutput };
  };

  it("is read-only and takes no company", async () => {
    const tool = (await indus.listTools()).tools.find((t) => t.name === "open_order_form");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    expect(Object.keys((tool?.inputSchema as { properties: object }).properties).sort()).toEqual(["customer", "items"]);
  });

  it.each([
    [INDUS, () => indus],
    [MARGALLA, () => margalla],
  ])("lists exactly %s's own customers and products", async (orgId, client) => {
    const { result, form } = await open(client());
    expect(result.isError).toBeFalsy();
    const truth = await lists(orgId);
    expect(truth.customers.length).toBeGreaterThan(0);
    expect(form.customers).toEqual(truth.customers);
    expect(form.products).toEqual(truth.products);
    expect(form.truncated).toEqual({ customers: false, products: false });
    expect(form.prefill).toEqual({ customer: null, items: [] });
    // The text says nothing was saved, and how to go on without the form.
    expect(textOf(result)).toContain("nothing has been saved yet");
    expect(textOf(result)).toContain("create_order");
  });

  it("starts from what the user said, as given, without checking it", async () => {
    // The form matches the names; a name that matches nothing is shown to the user to fix.
    const prefill = { customer: "madina", items: [{ product: "Sella Rice 5kg", quantity: 10 }, { product: "No Such Thing", quantity: 1 }] };
    const { result, form } = await open(indus, prefill);
    expect(result.isError).toBeFalsy();
    expect(form.prefill).toEqual(prefill);
    expect(textOf(result)).toContain('customer "madina"');
  });

  it("refuses input it doesn't take", async () => {
    for (const args of [
      { items: [{ product: "Sella Rice 5kg", quantity: 0 }] },
      { items: [{ product: "Sella Rice 5kg", quantity: 1.5 }] },
      { customer: "" },
      { org_id: MARGALLA },
    ]) {
      const answer = await indus
        .callTool({ name: "open_order_form", arguments: args })
        .then((result) => result.isError === true)
        .catch(() => true);
      expect(answer, JSON.stringify(args)).toBe(true);
    }
  });

  it("tells a company with no sales data there is nothing to order yet", async () => {
    const { result, form } = await open(newcomer);
    expect(result.isError).toBeFalsy();
    expect(form.customers).toEqual([]);
    expect(form.products).toEqual([]);
    expect(textOf(result)).toContain("no customers yet");
  });
});
