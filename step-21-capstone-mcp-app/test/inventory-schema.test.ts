// The database's own rules, checked by breaking them. The code has the same
// rules, with better messages; these hold even if the code is wrong.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-company";
import { SAMPLES } from "../scripts/seed-data";
import { forTenant } from "../src/db/tenant";
import { listOrders } from "../src/inventory/orders";
import { reorderReview } from "../src/inventory/reorder";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { deleteCompanies, newActor, seed } from "./helpers/inventory";

const indus = newActor();
const margalla = newActor();
const shop = newActor();

beforeAll(async () => {
  requireConnector();
  await Promise.all([seed(indus.orgId, "hardware"), seed(margalla.orgId, "electronics"), seed(shop.orgId, "trial")]);
}, 60_000);
afterAll(() => deleteCompanies([indus.orgId, margalla.orgId, shop.orgId]));

// Runs one statement as the owner, whom no policy stops, and always undoes it.
const asOwner = (sql: string, params: unknown[] = []) =>
  withOwnerDb(async (db) => {
    await db.query("BEGIN");
    try {
      return await db.query(sql, params).then(() => "allowed", (error: { constraint?: string; code?: string }) => error.constraint ?? error.code);
    } finally {
      await db.query("ROLLBACK");
    }
  });
const asServer = (sql: string) =>
  forTenant(indus, (db) => db.query(sql, [indus.orgId]), { write: true }).then(() => "allowed", (error: { code?: string }) => error.code);

describe("one company's rows can't point at another's", () => {
  it("refuses a price, an order or a movement that mixes companies, even as the owner", async () => {
    const both = [indus.orgId, margalla.orgId];
    expect(
      await asOwner(
        `INSERT INTO supplier_products (org_id, supplier_id, product_id, unit_cost)
         SELECT $1::text, (SELECT min(supplier_id) FROM suppliers WHERE org_id = $2), (SELECT min(product_id) FROM products WHERE org_id = $1), 1`,
        both,
      ),
    ).toBe("supplier_products_org_id_supplier_id_fkey");
    expect(
      await asOwner(
        `INSERT INTO stock_movements (org_id, product_id, kind, quantity, moved_by) SELECT $1::text, min(product_id), 'sold', -1, 'x' FROM products WHERE org_id = $2`,
        both,
      ),
    ).toBe("stock_movements_org_id_product_id_fkey");
    expect(
      await asOwner(
        `INSERT INTO purchase_orders (org_id, order_no, supplier_id, raised_by, raised_on, status)
         SELECT $1::text, 'PO-261227-AAAAA', min(supplier_id), 'x', now(), 'awaiting_approval' FROM suppliers WHERE org_id = $2`,
        both,
      ),
    ).toBe("purchase_orders_org_id_supplier_id_fkey");
  });
});

describe("a record can't contradict itself", () => {
  it.each([
    ["an approved order without an approval", "UPDATE purchase_orders SET status = 'approved' WHERE org_id = $1 AND status = 'awaiting_approval'", "approved_before"],
    ["a manager's approval without a manager", "UPDATE purchase_orders SET status = 'approved', approval = 'manager', approved_at = now() WHERE org_id = $1 AND status = 'awaiting_approval'", "manager_is_named"],
    ["a cancelled order without a reason", "UPDATE purchase_orders SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'x' WHERE org_id = $1 AND status = 'approved'", "cancelled_is_whole"],
    ["the same delivery on a line twice", "INSERT INTO stock_movements (org_id, product_id, kind, quantity, moved_by, order_id, line_no, delivery_ref) SELECT org_id, product_id, kind, 1, 'x', order_id, line_no, delivery_ref FROM stock_movements WHERE org_id = $1 AND kind = 'received' LIMIT 1", "one_delivery_per_line"],
    ["a sale that adds stock", "INSERT INTO stock_movements (org_id, product_id, kind, quantity, moved_by) SELECT $1::text, min(product_id), 'sold', 1, 'x' FROM products WHERE org_id = $1", "sign_fits_kind"],
    ["a correction without a reason", "INSERT INTO stock_movements (org_id, product_id, kind, quantity, moved_by) SELECT $1::text, min(product_id), 'counted', 1, 'x' FROM products WHERE org_id = $1", "a_count_says_why"],
    ["a target below the reorder point", "UPDATE products SET target_level = reorder_point - 1 WHERE org_id = $1 AND reorder_point > 0", "target_covers_reorder_point"],
    ["a preferred supplier who doesn't sell it", "UPDATE products AS p SET preferred_supplier_id = (SELECT supplier_id FROM suppliers WHERE org_id = $1 AND name = 'Punjab Tools and Paint') WHERE p.org_id = $1 AND p.code = 'HNG-075'", "preferred_supplier_sells_it"],
    ["two suppliers whose names differ only in capitals", "UPDATE suppliers SET name = 'saddar wholesale' WHERE org_id = $1 AND name = 'Karachi Fasteners Co'", "suppliers_name"],
  ])("refuses %s", async (_what, sql, constraint) => {
    expect(await asOwner(sql, [indus.orgId])).toBe(constraint);
  });
});

describe("the server can't rewrite history", () => {
  it.each([
    ["change a stock movement", "UPDATE stock_movements SET quantity = 1 WHERE org_id = $1"],
    ["delete a stock movement", "DELETE FROM stock_movements WHERE org_id = $1"],
    ["change what was ordered", "UPDATE purchase_order_lines SET quantity = 1 WHERE org_id = $1"],
    ["change who raised an order", "UPDATE purchase_orders SET raised_by = 'x' WHERE org_id = $1"],
    ["change an order's supplier", "UPDATE purchase_orders SET supplier_id = 1 WHERE org_id = $1"],
    ["delete an order", "DELETE FROM purchase_orders WHERE org_id = $1"],
    ["delete a product", "DELETE FROM products WHERE org_id = $1"],
  ])("can't %s", async (_what, sql) => {
    expect(await asServer(sql)).toBe("42501"); // insufficient_privilege
  });
  it("can move an order on (the control)", async () => {
    expect(await asServer("UPDATE purchase_orders SET expected_on = expected_on WHERE org_id = $1")).toBe("allowed");
  });
});

describe("the sample companies", () => {
  it("never had less than nothing in stock, on any day", async () => {
    const below = await withOwnerDb((db) =>
      db.query(
        `SELECT 1 FROM (SELECT sum(quantity) OVER (PARTITION BY org_id, product_id ORDER BY moved_at, movement_id) AS units
                          FROM stock_movements WHERE org_id = ANY($1)) AS running WHERE units < 0`,
        [[indus.orgId, margalla.orgId]],
      ),
    );
    expect(below.rowCount).toBe(0);
  });

  it.each(Object.entries(SAMPLES))("%s: orders follow the company's own rules", (_name, sample) => {
    for (const order of sample.orders) {
      const priced = order.lines.map((line) => {
        const [code, quantity, cost] = line as [string, number, number?];
        const price = sample.products.find((p) => p.code === code)!.prices.find(([supplier]) => supplier === order.supplier)!;
        expect(quantity, `${order.suffix} ${code}`).toBeGreaterThanOrEqual(price[2]);
        return quantity * (cost ?? price[1]);
      });
      const total = priced.reduce((sum, amount) => sum + amount, 0);
      const approval = (order as { approval?: string }).approval;
      expect(approval === "within_limit", `${order.suffix}: ${total}`).toBe(total <= sample.settings.approval_limit);
    }
  });

  it("the trial shop gives what verification/client-trial.md says", async () => {
    const [review, late] = await forTenant(shop, async (db) => [await reorderReview(db, shop.orgId), await listOrders(db, shop.orgId, { status: "late", limit: 10 })]);
    expect(review.suppliers).toMatchObject([
      { supplier: "Gujranwala Door Fittings", needs_approval: true, total: 54_960, items: [{ code: "HNG-4", on_hand: 14, order: 82 }, { code: "LCK-D", on_hand: 3, order: 17 }, { code: "TB-6", on_hand: 48, order: 72 }] },
    ]);
    expect(review.on_the_way).toMatchObject([{ code: "DSC-4", on_hand: 0, on_order: 100 }, { code: "HDL-D", on_hand: 4, on_order: 20 }]);
    expect(late.rows).toMatchObject([{ supplier: "Gujranwala Door Fittings", units_ordered: 20, units_received: 0 }]); // the one due today isn't late
  });

  it("are never added to a company that already has stock", async () => {
    await expect(withOwnerDb((db) => seedCompany(db, indus.orgId, "electronics"))).rejects.toThrow("already has products");
  });
});
