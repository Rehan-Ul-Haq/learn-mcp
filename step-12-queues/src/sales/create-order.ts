// Creating an order: the fixed SQL and the steps, run inside one transaction
// by the create_order tool (src/tools/create-order.ts).
//
// The model sends names and quantities only. Everything that matters for the
// money is decided here, from the database:
//   - which customer and products those names mean, within the caller's
//     company only ($1, from the verified token);
//   - the price of each line: today's list_price, copied into
//     order_items.unit_price in the same INSERT. That copy is the one step 5
//     kept on purpose, so the order keeps the price it was sold at when
//     list prices change later. The model can't send a price at all.
//   - the order number, made here, so the model can't pick or reuse one.

import type { DbClient as Client } from "../db/client";

export const MAX_LINES = 25;
export const MAX_QUANTITY = 10_000; // the same limit as the order_items CHECK
export const MAX_NAME_LENGTH = 200; // the same limit as the customers and products CHECKs

export interface OrderInput {
  customer: string;
  orderDate: string; // YYYY-MM-DD, already checked by the tool
  items: { product: string; quantity: number }[];
}

export interface CreatedOrder {
  order_no: string;
  order_date: string;
  customer: { name: string; city: string };
  lines: { product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
}

// Problems the model can fix by changing its request. Their messages are
// written for the model and the user, and name only what the caller sent or
// what their own company holds.
export type OrderProblem =
  | { kind: "unknown_customer"; customer: string }
  | { kind: "ambiguous_customer"; customer: string; matches: number }
  | { kind: "unknown_products"; products: string[] }
  | { kind: "ambiguous_products"; products: string[] };

// The customer, by exact email or by exact name, ignoring case. Names aren't
// unique (only emails are), so a name that matches two customers is refused
// rather than guessed. Rows of other companies never match ($1), so a
// customer of another company gets the same "no customer" answer as a name
// nobody uses: nothing here tells the caller that it exists elsewhere.
const FIND_CUSTOMER_SQL = `
SELECT customer_id, name, city
  FROM customers
 WHERE org_id = $1
   AND (email = lower($2) OR lower(name) = lower($2))
 ORDER BY customer_id
 LIMIT 2`;

// The products, by exact name, ignoring case (product names are unique per
// company, but only with their exact capitals).
const FIND_PRODUCTS_SQL = `
SELECT product_id, name, lower(name) AS key
  FROM products
 WHERE org_id = $1
   AND lower(name) = ANY($2::text[])`;

const INSERT_ORDER_SQL = `
INSERT INTO orders (org_id, order_no, customer_id, order_date)
VALUES ($1, $2, $3, $4)
RETURNING order_id`;

// One statement for every line. unit_price is read from products inside the
// INSERT, so the price saved is the price at this moment, in this
// transaction. If a product vanished in between, the price would be NULL and
// the NOT NULL rule would fail the whole order, never save part of it.
const INSERT_LINES_SQL = `
INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT $1::text, $2::bigint, line.product_id, line.quantity,
       (SELECT p.list_price FROM products AS p WHERE p.org_id = $1::text AND p.product_id = line.product_id)
  FROM unnest($3::bigint[], $4::int[]) WITH ORDINALITY AS line(product_id, quantity, n)
 ORDER BY line.n
RETURNING product_id, quantity, unit_price::float8 AS unit_price`;

// Runs the steps on `db`, which must already be inside a transaction
// (forTenant with write: true). Returns the created order, or the problem with the
// request. A problem is found before anything is written, so the
// transaction has nothing to undo.
export async function insertOrder(
  db: Client,
  orgId: string,
  orderNo: string,
  input: OrderInput,
): Promise<{ ok: true; order: CreatedOrder } | { ok: false; problem: OrderProblem }> {
  const customers = await db.query<{ customer_id: string; name: string; city: string }>(FIND_CUSTOMER_SQL, [
    orgId,
    input.customer,
  ]);
  if (customers.rows.length === 0) return { ok: false, problem: { kind: "unknown_customer", customer: input.customer } };
  if (customers.rows.length > 1) {
    return { ok: false, problem: { kind: "ambiguous_customer", customer: input.customer, matches: customers.rows.length } };
  }
  const customer = customers.rows[0];

  const wanted = input.items.map((item) => item.product.toLowerCase());
  const products = await db.query<{ product_id: string; name: string; key: string }>(FIND_PRODUCTS_SQL, [orgId, wanted]);
  const byKey = new Map<string, { product_id: string; name: string }[]>();
  for (const row of products.rows) byKey.set(row.key, [...(byKey.get(row.key) ?? []), row]);
  const unknown = input.items.filter((item) => !byKey.has(item.product.toLowerCase())).map((item) => item.product);
  if (unknown.length > 0) return { ok: false, problem: { kind: "unknown_products", products: unknown } };
  // One product per line. A name with the exact capitals always wins; only
  // when several products match ignoring capitals, and none exactly, is the
  // name ambiguous ("GREEN TEA" when both "Green Tea" and "green tea" exist).
  const pick = (product: string) => {
    const candidates = byKey.get(product.toLowerCase()) ?? [];
    if (candidates.length === 1) return candidates[0];
    return candidates.find((candidate) => candidate.name === product);
  };
  const ambiguous = input.items.filter((item) => pick(item.product) === undefined).map((item) => item.product);
  if (ambiguous.length > 0) return { ok: false, problem: { kind: "ambiguous_products", products: ambiguous } };
  const chosen = input.items.map((item) => pick(item.product)!);

  const order = await db.query<{ order_id: string }>(INSERT_ORDER_SQL, [
    orgId,
    orderNo,
    customer.customer_id,
    input.orderDate,
  ]);
  const lines = await db.query<{ product_id: string; quantity: number; unit_price: number }>(INSERT_LINES_SQL, [
    orgId,
    order.rows[0].order_id,
    chosen.map((p) => p.product_id),
    input.items.map((item) => item.quantity),
  ]);
  // A safety net, not an expected path: throwing here rolls the order back.
  if (lines.rows.length !== input.items.length) throw new Error("order lines were not all saved");

  const nameOf = new Map(chosen.map((p) => [p.product_id, p.name]));
  const saved = lines.rows.map((line) => ({
    product: nameOf.get(String(line.product_id)) ?? "",
    quantity: line.quantity,
    unit_price: line.unit_price,
    line_total: Math.round(line.unit_price * line.quantity * 100) / 100,
  }));
  return {
    ok: true,
    order: {
      order_no: orderNo,
      order_date: input.orderDate,
      customer: { name: customer.name, city: customer.city },
      lines: saved,
      total: Math.round(saved.reduce((sum, line) => sum + line.line_total, 0) * 100) / 100,
    },
  };
}

// A new order number: SO-<yymmdd>-<5 random characters>, such as
// SO-261202-K7Q2M. It fits the orders.order_no CHECK, and the date makes it
// readable on an invoice. The random part comes from a cryptographic source,
// so numbers can't be guessed, and 32^5 (about 33 million) choices per day
// make a clash unlikely; the tool still retries if one happens, because
// (org_id, order_no) is UNIQUE.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // no I, L, O or U: easy to read aloud
export function newOrderNo(orderDate: string): string {
  const random = crypto.getRandomValues(new Uint8Array(5));
  const suffix = Array.from(random, (byte) => ALPHABET[byte % 32]).join("");
  return `SO-${orderDate.slice(2).replaceAll("-", "")}-${suffix}`;
}
