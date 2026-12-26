// create_order, called the way Claude or ChatGPT calls it, against your
// step-19-dev branch.
//
// It writes, so it works in a throwaway company of its own: a random org_id
// with a tiny catalogue, made as the owner before the tests and deleted
// after them. The demo companies are only read (to prove another company's
// customers and products can't be used), so the other test files, which
// count the demo companies' orders, are never disturbed.

import type { Client } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { newOrderNo } from "../src/sales/create-order";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { connectMemberOf, mcpClient } from "./helpers/oauth";

const COMPANY = `test_orders_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const MARGALLA = "demo_margalla_supplies";

type Result = Awaited<ReturnType<Client["callTool"]>>;
type Created = {
  order_no: string;
  order_date: string;
  customer: { name: string; city: string };
  lines: { product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
};

function textOf(result: Result): string {
  return (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");
}

function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(),
  );
}
function addDays(isoDay: string, days: number): string {
  const date = new Date(`${isoDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// The test company's orders and lines, as the owner sees them.
async function savedOrders(): Promise<{ order_no: string; lines: number }[]> {
  return withOwnerDb(async (db) => {
    const { rows } = await db.query<{ order_no: string; lines: number }>(
      `SELECT o.order_no, count(i.product_id)::int AS lines
         FROM orders AS o LEFT JOIN order_items AS i USING (org_id, order_id)
        WHERE o.org_id = $1 GROUP BY o.order_no ORDER BY o.order_no`,
      [COMPANY],
    );
    return rows;
  });
}

describe("create_order", { timeout: 30_000 }, () => {
  let client: Client;

  beforeAll(async () => {
    await withOwnerDb(async (db) => {
      await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Test Staples')", [COMPANY]);
      await db.query(
        `INSERT INTO products (org_id, category_id, name, list_price)
         SELECT $1::text, category_id, p.name, p.price
           FROM categories,
                (VALUES ('Basmati Rice 5kg', 1500.00), ('Cooking Oil 1L', 600.00),
                        ('Green Tea', 300.00), ('green tea', 310.00)) AS p(name, price)
          WHERE org_id = $1`,
        [COMPANY],
      );
      await db.query(
        `INSERT INTO customers (org_id, name, email, city) VALUES
           ($1, 'Test Mart', 'buyer@testmart.example', 'Lahore'),
           ($1, 'Twin Traders', 'north@twin.example', 'Multan'),
           ($1, 'Twin Traders', 'south@twin.example', 'Karachi')`,
        [COMPANY],
      );
    });
    await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
      .bind(COMPANY, "Order Test Co", COMPANY.replaceAll("_", "-"), new Date().toISOString())
      .run();
    // A plain member: recording orders is for everyone in the company.
    client = await mcpClient((await connectMemberOf(COMPANY)).accessToken);
  }, 60_000);

  afterAll(async () => {
    await client?.close();
    // Lines go with their orders (ON DELETE CASCADE).
    await withOwnerDb(async (db) => {
      for (const table of ["event_outbox", "orders", "products", "categories", "customers"]) {
        await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [COMPANY]);
      }
    });
  });

  const order = (args: Record<string, unknown>) => client.callTool({ name: "create_order", arguments: args });

  it("is listed as a write that adds and doesn't destroy, and isn't safe to repeat", async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "create_order");
    expect(tool?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(tool?.inputSchema.additionalProperties).toBe(false);
    expect(Object.keys(tool?.inputSchema.properties ?? {}).sort()).toEqual(["customer", "items", "order_date"]);
  });

  it("saves the order and every line, at today's list price, and says what it saved", async () => {
    const result = await order({
      customer: "buyer@testmart.example",
      items: [
        { product: "Basmati Rice 5kg", quantity: 3 },
        { product: "cooking oil 1l", quantity: 2 }, // capitals don't matter
      ],
    });
    expect(result.isError).toBeFalsy();
    const created = result.structuredContent as Created;
    expect(created).toMatchObject({
      order_date: today(),
      customer: { name: "Test Mart", city: "Lahore" },
      lines: [
        { product: "Basmati Rice 5kg", quantity: 3, unit_price: 1500, line_total: 4500 },
        { product: "Cooking Oil 1L", quantity: 2, unit_price: 600, line_total: 1200 },
      ],
      total: 5700,
    });
    expect(created.order_no).toMatch(/^SO-\d{6}-[0-9A-Z]{5}$/);
    expect(textOf(result)).toContain(`Created order ${created.order_no}`);

    // What the database holds, read as the owner.
    const saved = await withOwnerDb(async (db) => {
      const { rows } = await db.query(
        `SELECT p.name AS product, i.quantity, i.unit_price::float8 AS unit_price, to_char(o.order_date, 'YYYY-MM-DD') AS day
           FROM orders AS o
           JOIN order_items AS i USING (org_id, order_id)
           JOIN products AS p USING (org_id, product_id)
          WHERE o.org_id = $1 AND o.order_no = $2 ORDER BY p.name`,
        [COMPANY, created.order_no],
      );
      return rows;
    });
    expect(saved).toEqual([
      { product: "Basmati Rice 5kg", quantity: 3, unit_price: 1500, day: today() },
      { product: "Cooking Oil 1L", quantity: 2, unit_price: 600, day: today() },
    ]);
  });

  it("keeps the price it was sold at when the list price changes later (step 5's copy on purpose)", async () => {
    const first = (await order({ customer: "Test Mart", items: [{ product: "Green Tea", quantity: 1 }] }))
      .structuredContent as Created;
    await withOwnerDb((db) =>
      db.query("UPDATE products SET list_price = 450 WHERE org_id = $1 AND name = 'Green Tea'", [COMPANY]),
    );
    const second = (await order({ customer: "Test Mart", items: [{ product: "Green Tea", quantity: 1 }] }))
      .structuredContent as Created;
    expect(second.lines[0].unit_price).toBe(450); // a new order pays the new price

    const firstPrice = await withOwnerDb(async (db) => {
      const { rows } = await db.query<{ unit_price: number }>(
        `SELECT i.unit_price::float8 AS unit_price FROM orders AS o JOIN order_items AS i USING (org_id, order_id)
          WHERE o.org_id = $1 AND o.order_no = $2`,
        [COMPANY, first.order_no],
      );
      return rows[0].unit_price;
    });
    expect(firstPrice).toBe(300); // the old order still shows what was paid
  });

  it("accepts a date in the past, within 90 days", async () => {
    const day = addDays(today(), -30);
    const result = await order({ customer: "Test Mart", order_date: day, items: [{ product: "Cooking Oil 1L", quantity: 1 }] });
    expect((result.structuredContent as Created).order_date).toBe(day);
  });

  describe("refuses, with an error the model can act on, and saves nothing", () => {
    it.each([
      [
        "an unknown customer",
        { customer: "nobody@nowhere.example", items: [{ product: "Green Tea", quantity: 1 }] },
        'no customer with the email or name "nobody@nowhere.example"',
      ],
      [
        "a name two customers share",
        { customer: "twin traders", items: [{ product: "Green Tea", quantity: 1 }] },
        "Use the customer's email instead",
      ],
      [
        "an unknown product, naming it",
        {
          customer: "Test Mart",
          items: [
            { product: "Green Tea", quantity: 1 },
            { product: "Saffron 1g", quantity: 1 },
          ],
        },
        'no product named "Saffron 1g"',
      ],
      [
        "a product name that only capitals tell apart",
        { customer: "Test Mart", items: [{ product: "GREEN TEA", quantity: 1 }] },
        "Use the exact capitals",
      ],
      [
        "the same product twice",
        {
          customer: "Test Mart",
          items: [
            { product: "Cooking Oil 1L", quantity: 1 },
            { product: "cooking oil 1L", quantity: 2 },
          ],
        },
        "Add the quantities together",
      ],
      [
        "a date in the future",
        { customer: "Test Mart", order_date: addDays(today(), 1), items: [{ product: "Green Tea", quantity: 1 }] },
        "is in the future",
      ],
      [
        "a date more than 90 days ago",
        { customer: "Test Mart", order_date: addDays(today(), -91), items: [{ product: "Green Tea", quantity: 1 }] },
        "more than 90 days ago",
      ],
    ])("%s", async (_label, args, message) => {
      const before = await savedOrders();
      const result = await order(args);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(textOf(result)).toContain(message);
      expect(textOf(result)).toContain("Nothing was saved.");
      expect(await savedOrders()).toEqual(before);
    });

    it("gives the same answer for another company's customer and product as for names nobody uses", async () => {
      const theirs = await withOwnerDb(async (db) => {
        const customer = await db.query<{ email: string }>(
          "SELECT email FROM customers WHERE org_id = $1 ORDER BY email LIMIT 1",
          [MARGALLA],
        );
        const product = await db.query<{ name: string }>("SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 1", [
          MARGALLA,
        ]);
        return { email: customer.rows[0].email, product: product.rows[0].name };
      });
      const forCustomer = (customer: string) =>
        order({ customer, items: [{ product: "Green Tea", quantity: 1 }] }).then((r) => textOf(r).replace(customer, "X"));
      expect(await forCustomer(theirs.email)).toBe(await forCustomer("nobody@nowhere.example"));

      const forProduct = (product: string) =>
        order({ customer: "Test Mart", items: [{ product, quantity: 1 }] }).then((r) => textOf(r).replace(product, "X"));
      expect(await forProduct(theirs.product)).toBe(await forProduct("Saffron 1g"));
    });
  });

  describe("refuses before any query runs", () => {
    it.each([
      ["no items", { customer: "Test Mart", items: [] }],
      ["more than 25 lines", { customer: "Test Mart", items: Array.from({ length: 26 }, (_, i) => ({ product: `P${i}`, quantity: 1 })) }],
      ["a zero quantity", { customer: "Test Mart", items: [{ product: "Green Tea", quantity: 0 }] }],
      ["a quantity over 10,000", { customer: "Test Mart", items: [{ product: "Green Tea", quantity: 10_001 }] }],
      ["a fraction of a unit", { customer: "Test Mart", items: [{ product: "Green Tea", quantity: 1.5 }] }],
      ["a price from the caller", { customer: "Test Mart", items: [{ product: "Green Tea", quantity: 1, unit_price: 1 }] }],
      ["an order number from the caller", { customer: "Test Mart", order_no: "SO-1", items: [{ product: "Green Tea", quantity: 1 }] }],
      ["a company", { customer: "Test Mart", orgId: MARGALLA, items: [{ product: "Green Tea", quantity: 1 }] }],
      ["a blank customer", { customer: "  ", items: [{ product: "Green Tea", quantity: 1 }] }],
      ["an impossible date", { customer: "Test Mart", order_date: "2026-02-30", items: [{ product: "Green Tea", quantity: 1 }] }],
    ])("%s", async (_label, args) => {
      const before = await savedOrders();
      const result = await order(args);
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("Input validation error");
      expect(await savedOrders()).toEqual(before);
    });
  });

  it("never saves part of an order: a failure after the order row undoes it", async () => {
    requireConnector();
    const orderNo = newOrderNo(today());
    // As the connector, the way the tool runs: insert the order row, then
    // fail before its lines are saved.
    const outcome = await forTenant({ orgId: COMPANY, database: "HYPERDRIVE" }, async (db) => {
      await db.query(
        `INSERT INTO orders (org_id, order_no, customer_id, order_date)
         SELECT $1::text, $2, customer_id, current_date FROM customers WHERE org_id = $1 AND email = 'buyer@testmart.example'`,
        [COMPANY, orderNo],
      );
      await db.query("SELECT 1 / 0"); // division_by_zero: the second statement fails
    }, { write: true }).then(
      () => "committed",
      (error: { code?: string }) => error.code,
    );
    expect(outcome).toBe("22012");
    expect((await savedOrders()).map((o) => o.order_no)).not.toContain(orderNo);
  });

  it("left every saved order with all its lines", async () => {
    const saved = await savedOrders();
    expect(saved.length).toBeGreaterThanOrEqual(4);
    for (const o of saved) expect(o.lines, o.order_no).toBeGreaterThan(0);
  });
});
