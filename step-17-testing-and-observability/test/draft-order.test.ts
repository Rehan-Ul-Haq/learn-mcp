// The draft order tools (src/tools/draft-order.ts), called the way Claude or
// ChatGPT calls them: a real sign-in and a real MCP client. The draft lives in
// each user's UserState Durable Object; submit_draft writes the order to your
// step-17-dev branch.
//
// Like create-order.test.ts, it writes only to a throwaway company of its own
// (a random org_id with a tiny catalogue), deleted after the tests. Every test
// signs in a NEW member, so each has its own empty draft and its own rate
// limit, and no test can use up another's 20 writes a minute.

import type { Client } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOwnerDb } from "./helpers/db";
import { connectMemberOf, mcpClient } from "./helpers/oauth";
import { callConfirmed } from "./helpers/confirm";

const COMPANY = `test_drafts_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

type Result = Awaited<ReturnType<Client["callTool"]>>;
type DraftView = { customer: string | null; order_date: string | null; items: { product: string; quantity: number }[]; ready_to_submit: boolean };

function textOf(result: Result): string {
  return (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");
}

async function orderCount(): Promise<number> {
  return withOwnerDb(async (db) => {
    const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [COMPANY]);
    return rows[0]!.n;
  });
}

const clients: Client[] = [];
// A new member of the test company, connected: their own draft, their own limit.
async function newMember(): Promise<{ client: Client; accessToken: string }> {
  const { accessToken } = await connectMemberOf(COMPANY);
  const client = await mcpClient(accessToken);
  clients.push(client);
  return { client, accessToken };
}

function tool(client: Client) {
  // Step 16: clear_draft needs the person's confirmation (test/helpers/confirm.ts).
  return (name: string, args: Record<string, unknown> = {}) => callConfirmed(client, name, args);
}

describe("draft order tools", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await withOwnerDb(async (db) => {
      await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Test Staples')", [COMPANY]);
      await db.query(
        `INSERT INTO products (org_id, category_id, name, list_price)
         SELECT $1::text, category_id, p.name, p.price
           FROM categories, (VALUES ('Basmati Rice 5kg', 1500.00), ('Cooking Oil 1L', 600.00)) AS p(name, price)
          WHERE org_id = $1`,
        [COMPANY],
      );
      await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Test Mart', 'buyer@testmart.example', 'Lahore')", [
        COMPANY,
      ]);
    });
    await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
      .bind(COMPANY, "Draft Test Co", COMPANY.replaceAll("_", "-"), new Date().toISOString())
      .run();
  }, 60_000);

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.close()));
    await withOwnerDb(async (db) => {
      for (const table of ["event_outbox", "orders", "products", "categories", "customers"]) {
        await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [COMPANY]);
      }
    });
  });

  it("lists the five tools with the right annotations and no company or user input", async () => {
    const { client } = await newMember();
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.add_to_draft?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(byName.view_draft?.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
    expect(byName.remove_from_draft?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(Object.keys(byName.remove_from_draft?.inputSchema.properties ?? {})).toEqual(["products"]);
    expect(byName.clear_draft?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.submit_draft?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(Object.keys(byName.add_to_draft?.inputSchema.properties ?? {}).sort()).toEqual(["customer", "items", "keep_products", "order_date"]);
    for (const name of ["view_draft", "submit_draft"]) {
      expect(Object.keys(byName[name]?.inputSchema.properties ?? {})).toEqual([]);
    }
    // Step 16: `confirmation` carries the two-call fallback's token.
    expect(Object.keys(byName.clear_draft?.inputSchema.properties ?? {})).toEqual(["confirmation"]);
  });

  it("builds a draft over several calls, submits it as an order, then empties it", async () => {
    const call = tool((await newMember()).client);
    await call("add_to_draft", { customer: "buyer@testmart.example", items: [{ product: "Basmati Rice 5kg", quantity: 2 }] });
    await call("add_to_draft", { items: [{ product: "basmati rice 5kg", quantity: 1 }, { product: "Cooking Oil 1L", quantity: 4 }] });

    const viewed = (await call("view_draft")).structuredContent as DraftView;
    expect(viewed).toEqual({
      customer: "buyer@testmart.example",
      order_date: null,
      items: [
        { product: "Basmati Rice 5kg", quantity: 3 },
        { product: "Cooking Oil 1L", quantity: 4 },
      ],
      ready_to_submit: true,
    });

    const before = await orderCount();
    const submitted = await call("submit_draft");
    expect(submitted.isError).toBeFalsy();
    expect(submitted.structuredContent).toMatchObject({
      customer: { name: "Test Mart", city: "Lahore" },
      lines: [
        { product: "Basmati Rice 5kg", quantity: 3, unit_price: 1500, line_total: 4500 },
        { product: "Cooking Oil 1L", quantity: 4, unit_price: 600, line_total: 2400 },
      ],
      total: 6900,
      draft_cleared: true,
    });
    expect(textOf(submitted)).toContain("The draft is now empty.");
    expect(await orderCount()).toBe(before + 1);

    expect(((await call("view_draft")).structuredContent as DraftView).items).toEqual([]);
  });

  it("keeps the draft, and saves nothing, when the order is refused", async () => {
    const call = tool((await newMember()).client);
    await call("add_to_draft", { customer: "buyer@testmart.example", items: [{ product: "Golden Spoons", quantity: 1 }] });
    const before = await orderCount();

    const submitted = await call("submit_draft");
    expect(submitted.isError).toBe(true);
    expect(textOf(submitted)).toContain('no product named "Golden Spoons"');
    expect(textOf(submitted)).toContain("The draft is kept as it was.");
    expect(await orderCount()).toBe(before);
    expect(((await call("view_draft")).structuredContent as DraftView).items).toEqual([{ product: "Golden Spoons", quantity: 1 }]);
  });

  it("fixes a mistake with remove_from_draft, then submits the corrected order", async () => {
    const call = tool((await newMember()).client);
    await call("add_to_draft", { customer: "Test Mart", items: [{ product: "Golden Spoons", quantity: 1 }, { product: "Cooking Oil 1L", quantity: 2 }] });

    const removed = await call("remove_from_draft", { products: ["golden spoons"] });
    expect(removed.isError).toBeFalsy();
    expect((removed.structuredContent as DraftView).items).toEqual([{ product: "Cooking Oil 1L", quantity: 2 }]);

    const again = await call("remove_from_draft", { products: ["Golden Spoons"] });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toContain("None of these is in the draft");

    const submitted = await call("submit_draft");
    expect(submitted.isError).toBeFalsy();
    expect(submitted.structuredContent).toMatchObject({ lines: [{ product: "Cooking Oil 1L", quantity: 2 }], draft_cleared: true });
  });

  // Step 17: a draft left over from one customer went out on the next one's order.
  it("never mixes two customers' products, but lets the user correct a name", async () => {
    const call = tool((await newMember()).client);
    await call("add_to_draft", { customer: "Tset Mart", items: [{ product: "Cooking Oil 1L", quantity: 2 }] });

    const mixed = await call("add_to_draft", { customer: "Another Shop", items: [{ product: "Basmati Rice 5kg", quantity: 1 }] });
    expect(mixed.isError).toBe(true);
    expect(textOf(mixed)).toContain('already has 1 product(s) for "Tset Mart"');
    const kept = (await call("view_draft")).structuredContent as DraftView;
    expect(kept).toMatchObject({ customer: "Tset Mart", items: [{ product: "Cooking Oil 1L", quantity: 2 }] });

    // The same customer again, in other capitals, is no change.
    expect((await call("add_to_draft", { customer: "tset mart", items: [{ product: "Cooking Oil 1L", quantity: 1 }] })).isError).toBeFalsy();
    // The name was misspelled: the products stay, and the order goes through.
    expect((await call("add_to_draft", { customer: "Test Mart", keep_products: true })).isError).toBeFalsy();
    const submitted = await call("submit_draft");
    expect(submitted.isError, textOf(submitted)).toBeFalsy();
    expect(submitted.structuredContent).toMatchObject({ customer: { name: "Test Mart" }, lines: [{ product: "Cooking Oil 1L", quantity: 3 }] });
  });

  it("refuses to submit a draft with no customer or no products", async () => {
    const call = tool((await newMember()).client);
    expect(textOf(await call("submit_draft"))).toContain("doesn't have a customer and products");
    await call("add_to_draft", { items: [{ product: "Cooking Oil 1L", quantity: 1 }] });
    const noCustomer = await call("submit_draft");
    expect(noCustomer.isError).toBe(true);
    expect(textOf(noCustomer)).toContain("doesn't have a customer");
  });

  it("turns two submits at the same moment into one order", async () => {
    const call = tool((await newMember()).client);
    await call("add_to_draft", { customer: "Test Mart", items: [{ product: "Cooking Oil 1L", quantity: 1 }] });
    const before = await orderCount();

    const results = await Promise.all([call("submit_draft"), call("submit_draft")]);
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    expect(textOf(results.find((r) => r.isError)!)).toMatch(/already being submitted|doesn't have/);
    expect(await orderCount()).toBe(before + 1);
  });

  it("keeps the draft between connections, and clear_draft empties it", async () => {
    const { client, accessToken } = await newMember();
    await tool(client)("add_to_draft", { customer: "Test Mart", items: [{ product: "Cooking Oil 1L", quantity: 2 }] });

    // A new MCP connection for the same user, as after a reconnect or in a
    // second client, reaches the same draft: it is keyed by the user, not the
    // connection.
    const again = await mcpClient(accessToken);
    clients.push(again);
    expect(((await tool(again)("view_draft")).structuredContent as DraftView).items).toEqual([{ product: "Cooking Oil 1L", quantity: 2 }]);

    const cleared = await tool(again)("clear_draft");
    expect(cleared.structuredContent).toEqual({ customer: null, order_date: null, items: [], ready_to_submit: false });
  });

  it("never shows one member's draft to another member of the same company", async () => {
    const ana = tool((await newMember()).client);
    const omar = tool((await newMember()).client);
    await ana("add_to_draft", { customer: "Test Mart", items: [{ product: "Basmati Rice 5kg", quantity: 9 }] });
    expect(((await omar("view_draft")).structuredContent as DraftView).items).toEqual([]);
  });

  it("refuses an empty change and a malformed one, recoverably", async () => {
    const call = tool((await newMember()).client);
    const empty = await call("add_to_draft", {});
    expect(empty.isError).toBe(true);
    expect(textOf(empty)).toContain("Nothing to add");

    const overLimit = await call("add_to_draft", { items: [{ product: "Cooking Oil 1L", quantity: 10_001 }] });
    expect(overLimit.isError).toBe(true);
  });
});
