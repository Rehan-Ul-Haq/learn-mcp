// Stock: what is on hand, what is running low, and every way it changes except
// a delivery (src/inventory/orders.ts).

import type { DbClient } from "../db/client";
import type { StockRow } from "../widgets/contracts";
import { containsPattern, done, findProducts, lockProducts, onHand, type Outcome, problem } from "./shared";

// Each product with what is on hand, what is on its way, and what to order.
//   on_hand   the sum of its movements
//   on_order  still to come on open orders, approved or not, so nobody orders
//             the same thing twice while an order waits
//   suggested_quantity  what brings it back to its target level, but at least
//             what the preferred supplier sells at a time; 0 if it needs none
export const STOCK_CTE = `
WITH hand AS (
  SELECT product_id, sum(quantity)::int AS units FROM stock_movements WHERE org_id = $1 GROUP BY product_id
), arrived AS (
  SELECT order_id, line_no, sum(quantity)::int AS units
    FROM stock_movements WHERE org_id = $1 AND kind = 'received' GROUP BY order_id, line_no
), coming AS (
  SELECT l.product_id, sum(l.quantity - coalesce(a.units, 0))::int AS units
    FROM purchase_orders AS o
    JOIN purchase_order_lines AS l ON l.org_id = o.org_id AND l.order_id = o.order_id
    LEFT JOIN arrived AS a ON a.order_id = l.order_id AND a.line_no = l.line_no
   WHERE o.org_id = $1 AND o.status IN ('awaiting_approval', 'approved', 'sent')
   GROUP BY l.product_id
), levels AS (
  SELECT p.product_id, p.code, p.name, p.category, p.unit, p.reorder_point, p.target_level,
         coalesce(h.units, 0) AS on_hand, coalesce(c.units, 0) AS on_order,
         s.name AS supplier, sp.unit_cost, coalesce(sp.min_order, 1) AS min_order
    FROM products AS p
    LEFT JOIN hand   AS h ON h.product_id = p.product_id
    LEFT JOIN coming AS c ON c.product_id = p.product_id
    LEFT JOIN suppliers AS s ON s.org_id = p.org_id AND s.supplier_id = p.preferred_supplier_id
    LEFT JOIN supplier_products AS sp
           ON sp.org_id = p.org_id AND sp.supplier_id = p.preferred_supplier_id AND sp.product_id = p.product_id
   WHERE p.org_id = $1
), stock AS (
  SELECT product_id, code, name, category, unit, on_hand, on_order, reorder_point, target_level,
         CASE WHEN on_hand <= 0 THEN 'out' WHEN on_hand <= reorder_point THEN 'low' ELSE 'ok' END AS state,
         supplier, unit_cost::float8 AS unit_cost,
         CASE WHEN on_hand + on_order <= reorder_point AND on_hand + on_order < target_level
              THEN greatest(target_level - on_hand - on_order, min_order) ELSE 0 END AS suggested_quantity
    FROM levels
)`;

const COLUMNS =
  "code, name, category, unit, on_hand, on_order, reorder_point, target_level, state, supplier, unit_cost, suggested_quantity";

export interface StockFilter {
  show: "all" | "low" | "out";
  search?: string;
  supplier?: string;
  after?: string; // the last code of the page before
  limit: number;
}

export async function listStock(db: DbClient, orgId: string, filter: StockFilter): Promise<{ rows: StockRow[]; more: boolean }> {
  const { rows } = await db.query<StockRow>(
    `${STOCK_CTE}
     SELECT ${COLUMNS} FROM stock
      WHERE ($2 = 'all' OR ($2 = 'low' AND state <> 'ok') OR ($2 = 'out' AND state = 'out'))
        AND ($3::text IS NULL OR code ILIKE $3 OR name ILIKE $3 OR category ILIKE $3)
        AND ($4::text IS NULL OR supplier ILIKE $4)
        AND ($5::text IS NULL OR code > $5)
      ORDER BY code LIMIT $6`,
    [
      orgId,
      filter.show,
      filter.search ? containsPattern(filter.search) : null,
      filter.supplier ? containsPattern(filter.supplier) : null,
      filter.after ?? null,
      filter.limit + 1, // one extra, to know if more exist
    ],
  );
  return { rows: rows.slice(0, filter.limit), more: rows.length > filter.limit };
}

export async function stockCounts(db: DbClient, orgId: string): Promise<{ products: number; low: number; out: number }> {
  const { rows } = await db.query<{ products: number; low: number; out: number }>(
    `${STOCK_CTE}
     SELECT count(*)::int AS products, count(*) FILTER (WHERE state = 'low')::int AS low, count(*) FILTER (WHERE state = 'out')::int AS out
       FROM stock`,
    [orgId],
  );
  return rows[0];
}

export async function stockOf(db: DbClient, orgId: string, productId: string): Promise<StockRow> {
  const { rows } = await db.query<StockRow>(`${STOCK_CTE} SELECT ${COLUMNS} FROM stock WHERE product_id = $2`, [orgId, productId]);
  return rows[0];
}

// ---- Changing it -----------------------------------------------------------

export interface Moved {
  code: string;
  name: string;
  unit: string;
  change: number;
  on_hand: number;
}

const ADD_MOVEMENTS_SQL = `
INSERT INTO stock_movements (org_id, product_id, kind, quantity, reason, moved_by)
SELECT $1::text, m.product_id, $2, m.quantity, $3, $4
  FROM unnest($5::bigint[], $6::int[]) AS m(product_id, quantity)`;

export type MovementKind = "sold" | "used" | "returned";

// Goods sold, used or brought back. All of the items, or none.
export async function recordMovement(
  db: DbClient,
  who: { orgId: string; userId: string },
  input: { kind: MovementKind; items: { product: string; quantity: number }[]; reason?: string },
): Promise<Outcome<Moved[]>> {
  const found = await findProducts(db, who.orgId, input.items.map((item) => item.product));
  if (!found.ok) return found;
  const ids = found.value.map((product) => product.id);
  await lockProducts(db, who.orgId, ids);
  const before = await onHand(db, who.orgId, ids);

  const sign = input.kind === "returned" ? 1 : -1;
  const moved = found.value.map((product, i) => {
    const change = sign * input.items[i].quantity;
    return { code: product.code, name: product.name, unit: product.unit, change, on_hand: before.get(product.id)! + change };
  });
  const short = moved.filter((m) => m.on_hand < 0);
  if (short.length > 0) {
    const list = short.map((m) => `${m.code}: ${m.on_hand - m.change} on hand, ${-m.change} asked for`).join("; ");
    return problem(`There isn't enough stock. ${list}. If the shelf says otherwise, a manager can put the count right with correct_stock.`);
  }
  await db.query(ADD_MOVEMENTS_SQL, [who.orgId, input.kind, input.reason ?? null, who.userId, ids, moved.map((m) => m.change)]);
  return done(moved);
}

// Sets products to what was counted, by adding the difference. It takes the
// count and not the difference, so doing it twice changes nothing.
export async function applyCounts(
  db: DbClient,
  who: { orgId: string; userId: string },
  counts: { id: string; counted: number }[],
  reason: string,
): Promise<Map<string, number>> {
  const ids = counts.map((c) => c.id);
  await lockProducts(db, who.orgId, ids);
  const before = await onHand(db, who.orgId, ids);
  const changes = new Map(counts.map((c) => [c.id, c.counted - before.get(c.id)!]));
  const changed = [...changes].filter(([, change]) => change !== 0);
  if (changed.length > 0) {
    await db.query(ADD_MOVEMENTS_SQL, [who.orgId, "counted", reason, who.userId, changed.map(([id]) => id), changed.map(([, change]) => change)]);
  }
  return changes;
}
