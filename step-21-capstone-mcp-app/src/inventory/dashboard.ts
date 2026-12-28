// The parts of the dashboard. The model picks which ones to show; every title
// and figure is made here, from the database.

import type { DbClient } from "../db/client";
import { money } from "../results";
import type { DashboardPart, DashboardView } from "../widgets/contracts";
import { STOCK_CTE, stockCounts } from "./stock";

export const MAX_ROWS = 10;

export interface Asked {
  days: number; // how far back most_used looks
  today: string;
  currency: string;
}

export async function dashboardPart(db: DbClient, orgId: string, part: DashboardPart, asked: Asked): Promise<DashboardView> {
  switch (part) {
    case "overview":
      return overview(db, orgId, asked);
    case "running_low":
      return runningLow(db, orgId);
    case "stock_value":
      return stockValue(db, orgId);
    case "waiting_approval":
      return waiting(db, orgId, asked);
    case "late_deliveries":
      return late(db, orgId, asked);
    case "most_used":
      return mostUsed(db, orgId, asked);
  }
}

const some = (rows: number, all: number) => (all > rows ? `Showing ${rows} of ${all}.` : undefined);

async function overview(db: DbClient, orgId: string, { today, currency }: Asked): Promise<DashboardView> {
  const counts = await stockCounts(db, orgId);
  const { value, unpriced } = await totalValue(db, orgId);
  const { rows } = await db.query<{ waiting: number; waiting_total: number; late: number; oldest: string | null }>(
    `SELECT count(*) FILTER (WHERE o.status = 'awaiting_approval')::int AS waiting,
            coalesce(sum(cost.total) FILTER (WHERE o.status = 'awaiting_approval'), 0)::float8 AS waiting_total,
            count(*) FILTER (WHERE o.status = 'sent' AND o.expected_on < $2::date)::int AS late,
            to_char(min(o.expected_on) FILTER (WHERE o.status = 'sent' AND o.expected_on < $2::date), 'YYYY-MM-DD') AS oldest
       FROM purchase_orders AS o
       JOIN (SELECT l.order_id, sum(l.quantity * l.unit_cost) AS total FROM purchase_order_lines AS l WHERE l.org_id = $1 GROUP BY l.order_id) AS cost
         ON cost.order_id = o.order_id
      WHERE o.org_id = $1`,
    [orgId, today],
  );
  const orders = rows[0];
  return {
    type: "kpi",
    part: "overview",
    title: "The stockroom today",
    note: valueNote(unpriced),
    empty: "Your company has no products yet.",
    figures:
      counts.products === 0
        ? []
        : [
            { label: "Stock value (estimate)", value: Math.round(value), format: "money" },
            { label: "Running low", value: counts.low, format: "count", detail: `of ${counts.products} products` },
            { label: "Out of stock", value: counts.out, format: "count" },
            { label: "Waiting for approval", value: orders.waiting, format: "count", ...(orders.waiting > 0 ? { detail: `worth ${money(currency, orders.waiting_total)}` } : {}) },
            { label: "Late deliveries", value: orders.late, format: "count", ...(orders.oldest ? { detail: `oldest was due ${orders.oldest}` } : {}) },
          ],
  };
}

const valueNote = (unpriced: number) =>
  "Stock value is on hand × what the preferred supplier charges today. It is an estimate, not an accounting figure." +
  (unpriced > 0 ? ` ${unpriced} product(s) in stock have no price and aren't counted.` : "");

async function totalValue(db: DbClient, orgId: string): Promise<{ value: number; unpriced: number }> {
  const { rows } = await db.query<{ value: number; unpriced: number }>(
    `${STOCK_CTE}
     SELECT coalesce(sum(on_hand * unit_cost), 0)::float8 AS value, count(*) FILTER (WHERE on_hand > 0 AND unit_cost IS NULL)::int AS unpriced FROM stock`,
    [orgId],
  );
  return rows[0];
}

async function runningLow(db: DbClient, orgId: string): Promise<DashboardView> {
  const { rows } = await db.query<Record<string, string | number | null> & { all: number }>(
    `${STOCK_CTE}
     SELECT code, name, on_hand, on_order, reorder_point, nullif(suggested_quantity, 0) AS suggested_quantity, count(*) OVER ()::int AS all
       FROM stock WHERE state <> 'ok'
      ORDER BY state = 'out' DESC, on_hand::float8 / greatest(reorder_point, 1), code LIMIT $2`,
    [orgId, MAX_ROWS],
  );
  return {
    type: "table",
    part: "running_low",
    title: "Running low",
    note: some(rows.length, rows[0]?.all ?? 0) ?? (rows.length > 0 ? "Most urgent first." : undefined),
    empty: "Nothing is running low.",
    columns: [
      { key: "code", label: "Code", format: "text" },
      { key: "name", label: "Product", format: "text", wrap: true },
      { key: "on_hand", label: "On hand", format: "count" },
      { key: "on_order", label: "On order", format: "count" },
      { key: "reorder_point", label: "Reorder at", format: "count" },
      { key: "suggested_quantity", label: "Order now", format: "count" },
    ],
    rows: rows.map(({ all: _all, ...row }) => row),
  };
}

async function stockValue(db: DbClient, orgId: string): Promise<DashboardView> {
  const { rows } = await db.query<{ label: string; value: number }>(
    `${STOCK_CTE}
     SELECT coalesce(category, 'No category') AS label, sum(on_hand * unit_cost)::float8 AS value
       FROM stock WHERE on_hand > 0 AND unit_cost IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1`,
    [orgId],
  );
  const { value: total, unpriced } = await totalValue(db, orgId);
  // The smallest ones together, so the bars still add up to the whole.
  const top = rows.length > MAX_ROWS ? rows.slice(0, MAX_ROWS - 1) : rows;
  const rest = rows.slice(top.length).reduce((sum, row) => sum + row.value, 0);
  const points = rest > 0 ? [...top, { label: "All others", value: Math.round(rest * 100) / 100 }] : top;
  return {
    type: "chart",
    part: "stock_value",
    title: "Stock value by category",
    note: valueNote(unpriced),
    empty: "Nothing in stock has a price yet.",
    format: "money",
    labels: { point: "Category", value: "Value" },
    points: points.map((point) => ({ ...point, share: total > 0 ? Math.round((point.value / total) * 1000) / 10 : 0 })),
  };
}

// Open orders in one status, the oldest first: those are the ones forgotten.
interface OpenOrder {
  order_no: string;
  supplier: string;
  total: number;
  since: number; // days since it was raised (waiting) or due (late)
  due: string | null;
  arrived: string;
  reminded: string | null;
  all: number;
}
async function oldestOrders(db: DbClient, orgId: string, today: string, which: "waiting" | "late"): Promise<OpenOrder[]> {
  const { rows } = await db.query<OpenOrder>(
    `SELECT o.order_no, s.name AS supplier, sum(l.quantity * l.unit_cost)::float8 AS total,
            $2::date - CASE WHEN $3 = 'late' THEN o.expected_on ELSE o.raised_on END AS since,
            to_char(o.expected_on, 'YYYY-MM-DD') AS due,
            (SELECT coalesce(sum(m.quantity), 0) FROM stock_movements AS m WHERE m.org_id = o.org_id AND m.order_id = o.order_id)
              || ' of ' || sum(l.quantity) AS arrived,
            (SELECT to_char(r.reminded_at, 'YYYY-MM-DD') || CASE WHEN r.sent > 0 THEN '' ELSE ' (no email)' END
               FROM order_reminders AS r WHERE r.org_id = o.org_id AND r.order_id = o.order_id ORDER BY r.reminded_at DESC LIMIT 1) AS reminded,
            count(*) OVER ()::int AS all
       FROM purchase_orders AS o
       JOIN suppliers AS s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
       JOIN purchase_order_lines AS l ON l.org_id = o.org_id AND l.order_id = o.order_id
      WHERE o.org_id = $1
        AND CASE WHEN $3 = 'late' THEN o.status = 'sent' AND o.expected_on < $2::date ELSE o.status = 'awaiting_approval' END
      GROUP BY o.org_id, o.order_id, s.name
      ORDER BY since DESC, o.order_no LIMIT $4`,
    [orgId, today, which, MAX_ROWS],
  );
  return rows;
}

async function waiting(db: DbClient, orgId: string, { today }: Asked): Promise<DashboardView> {
  const rows = await oldestOrders(db, orgId, today, "waiting");
  return {
    type: "table",
    part: "waiting_approval",
    title: "Waiting for a manager's approval",
    note: some(rows.length, rows[0]?.all ?? 0) ?? (rows.length > 0 ? "Longest wait first." : undefined),
    empty: "No order is waiting for approval.",
    columns: [
      { key: "order_no", label: "Order", format: "text" },
      { key: "supplier", label: "Supplier", format: "text", wrap: true },
      { key: "since", label: "Days waiting", format: "count" },
      { key: "total", label: "Total", format: "money" },
      { key: "reminded", label: "Last reminder", format: "text" },
    ],
    rows: rows.map(({ order_no, supplier, since, total, reminded }) => ({ order_no, supplier, since, total, reminded })),
  };
}

async function late(db: DbClient, orgId: string, { today }: Asked): Promise<DashboardView> {
  const rows = await oldestOrders(db, orgId, today, "late");
  return {
    type: "table",
    part: "late_deliveries",
    title: "Late deliveries",
    note: some(rows.length, rows[0]?.all ?? 0) ?? (rows.length > 0 ? "Most overdue first." : undefined),
    empty: "No delivery is late.",
    columns: [
      { key: "order_no", label: "Order", format: "text" },
      { key: "supplier", label: "Supplier", format: "text", wrap: true },
      { key: "due", label: "Was due", format: "text" },
      { key: "since", label: "Days late", format: "count" },
      { key: "arrived", label: "Units arrived", format: "text" },
      { key: "reminded", label: "Last reminder", format: "text" },
    ],
    rows: rows.map(({ order_no, supplier, due, since, arrived, reminded }) => ({ order_no, supplier, due, since, arrived, reminded })),
  };
}

async function mostUsed(db: DbClient, orgId: string, { days }: Asked): Promise<DashboardView> {
  const { rows } = await db.query<{ label: string; value: number }>(
    `SELECT p.name || ' (' || p.unit || ')' AS label, -sum(m.quantity)::int AS value
       FROM stock_movements AS m
       JOIN products AS p ON p.org_id = m.org_id AND p.product_id = m.product_id
      WHERE m.org_id = $1 AND m.kind IN ('sold', 'used') AND m.moved_at > now() - make_interval(days => $2::int)
      GROUP BY p.org_id, p.product_id ORDER BY 2 DESC, p.code LIMIT $3`,
    [orgId, days, MAX_ROWS],
  );
  return {
    type: "chart",
    part: "most_used",
    title: "Most used products",
    note: `Units sold or used in the last ${days} days. Units differ: a box counts as one.`,
    empty: `Nothing was sold or used in the last ${days} days.`,
    format: "count",
    labels: { point: "Product", value: "Units out" },
    points: rows,
  };
}
