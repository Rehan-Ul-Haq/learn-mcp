// What the reorder form opens with: which supplier, what they sell, and how many
// of each. It only reads. Saving is create_purchase_order, which checks and
// prices everything again.

import type { DbClient } from "../db/client";
import { settingsIn } from "../tenant/settings";
import type { ReorderFormOutput, ReorderProduct } from "../widgets/contracts";
import { approvedAtOnceUpTo } from "./orders";
import { containsPattern, MAX_ITEMS } from "./shared";
import { STOCK_CTE } from "./stock";

export const MAX_FORM_PRODUCTS = 200;
export const MAX_FORM_SUPPLIERS = 100;

export interface Wanted {
  supplier?: string;
  items?: { product: string; quantity?: number }[];
}
type SupplierChoice = ReorderFormOutput["suppliers"][number] & { id: string; lead_time_days: number };

export async function reorderForm(db: DbClient, orgId: string, wanted: Wanted): Promise<ReorderFormOutput> {
  const settings = await settingsIn(db, orgId);
  const { rows: suppliers } = await db.query<SupplierChoice>(
    `${STOCK_CTE}
     SELECT s.supplier_id::text AS id, s.name, s.lead_time_days,
            count(stock.product_id) FILTER (WHERE stock.suggested_quantity > 0)::int AS to_reorder,
            coalesce(sum(stock.suggested_quantity * stock.unit_cost), 0)::float8 AS estimated_cost
       FROM suppliers AS s
       LEFT JOIN stock ON stock.supplier = s.name
      WHERE s.org_id = $1 AND EXISTS (SELECT 1 FROM supplier_products AS sp WHERE sp.org_id = s.org_id AND sp.supplier_id = s.supplier_id)
      GROUP BY s.org_id, s.supplier_id
      ORDER BY to_reorder DESC, lower(s.name) LIMIT $2`,
    [orgId, MAX_FORM_SUPPLIERS],
  );

  const unmatched: string[] = [];
  let chosen = wanted.supplier === undefined ? undefined : oneMatch(suppliers, wanted.supplier, (s) => [s.name]);
  if (wanted.supplier !== undefined && !chosen) unmatched.push(wanted.supplier);
  if (wanted.supplier === undefined) {
    const items = wanted.items ?? [];
    chosen = items.length > 0 ? await sellerOf(db, orgId, suppliers, items.map((item) => item.product)) : suppliers.find((s) => s.to_reorder > 0);
  }

  const listed = suppliers.map(({ name, to_reorder, estimated_cost }) => ({ name, to_reorder, estimated_cost }));
  if (!chosen) {
    unmatched.push(...(wanted.items ?? []).map((item) => item.product));
    return {
      suppliers: listed, supplier: null, lead_time_days: null, products: [], lines: [], unmatched, more_products: false,
      currency: settings.currency, approved_at_once_up_to: settings.approval_limit,
    };
  }

  const { rows: products } = await db.query<ReorderProduct>(
    `${STOCK_CTE}
     SELECT stock.code, stock.name, stock.unit, stock.on_hand, stock.on_order, stock.reorder_point, stock.state,
            sp.unit_cost::float8 AS unit_cost, sp.min_order,
            CASE WHEN stock.supplier = $3 THEN stock.suggested_quantity ELSE 0 END AS suggested_quantity
       FROM supplier_products AS sp
       JOIN stock ON stock.product_id = sp.product_id
      WHERE sp.org_id = $1 AND sp.supplier_id = $2
      ORDER BY (stock.supplier = $3 AND stock.suggested_quantity > 0) DESC NULLS LAST, stock.code LIMIT $4`,
    [orgId, chosen.id, chosen.name, MAX_FORM_PRODUCTS + 1],
  );
  const shown = products.slice(0, MAX_FORM_PRODUCTS);

  const lines = new Map<string, number>();
  for (const { product, quantity } of wanted.items ?? []) {
    const match = oneMatch(shown, product, (p) => [p.code, p.name]);
    if (match) lines.set(match.code, quantity ?? Math.max(match.suggested_quantity, match.min_order));
    else unmatched.push(product);
  }
  // Nothing in particular was asked for: start with what needs ordering.
  if (!wanted.items?.length) for (const p of shown) if (p.suggested_quantity > 0) lines.set(p.code, p.suggested_quantity);

  return {
    suppliers: listed,
    supplier: chosen.name,
    lead_time_days: chosen.lead_time_days,
    products: shown,
    lines: [...lines].slice(0, MAX_ITEMS).map(([code, quantity]) => ({ code, quantity })),
    unmatched,
    more_products: products.length > MAX_FORM_PRODUCTS,
    currency: settings.currency,
    approved_at_once_up_to: await approvedAtOnceUpTo(db, orgId, chosen.id, settings),
  };
}

// The one row people mean: the same words, or else the only one containing them.
// With two or more, the form asks instead of guessing.
export function oneMatch<T>(rows: T[], said: string, names: (row: T) => string[]): T | undefined {
  const text = said.trim().toLowerCase();
  const exact = rows.filter((row) => names(row).some((name) => name.toLowerCase() === text));
  if (exact.length > 0) return exact.length === 1 ? exact[0] : undefined;
  const partly = rows.filter((row) => names(row).some((name) => name.toLowerCase().includes(text)));
  return partly.length === 1 ? partly[0] : undefined;
}

// Products named, but no supplier: whoever sells the most of them, and first of
// all the one they are normally bought from.
async function sellerOf(db: DbClient, orgId: string, suppliers: SupplierChoice[], products: string[]): Promise<SupplierChoice | undefined> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT sp.supplier_id::text AS id
       FROM unnest($2::text[]) AS said(pattern)
       JOIN products AS p ON p.org_id = $1 AND (p.code ILIKE said.pattern OR p.name ILIKE said.pattern)
       JOIN supplier_products AS sp ON sp.org_id = p.org_id AND sp.product_id = p.product_id
      GROUP BY sp.supplier_id
      ORDER BY count(DISTINCT said.pattern) DESC, count(*) FILTER (WHERE p.preferred_supplier_id = sp.supplier_id) DESC, sp.supplier_id LIMIT 1`,
    [orgId, products.map((product) => containsPattern(product.trim()))],
  );
  return suppliers.find((s) => s.id === rows[0]?.id);
}

// ---- The weekly review -----------------------------------------------------

export const MAX_REVIEW_PRODUCTS = 100;

export interface ReviewItem {
  code: string;
  name: string;
  unit: string;
  on_hand: number;
  on_order: number;
  reorder_point: number;
  order: number;
  cost: number;
}
export interface Review {
  suppliers: { supplier: string; lead_time_days: number; items: ReviewItem[]; total: number; needs_approval: boolean }[];
  no_supplier: { code: string; name: string; on_hand: number }[]; // low, but nobody's price is known
  on_the_way: { code: string; name: string; on_hand: number; on_order: number }[]; // low, and already ordered
  more: boolean;
  currency: string;
}

// Everything that is low, sorted into what to order from whom, what is coming
// already, and what can't be ordered yet.
export async function reorderReview(db: DbClient, orgId: string): Promise<Review> {
  const settings = await settingsIn(db, orgId);
  type Low = Omit<ReviewItem, "order" | "cost"> & { suggested_quantity: number; unit_cost: number | null; supplier: string | null; supplier_id: string | null; lead_time_days: number | null };
  const { rows } = await db.query<Low>(
    `${STOCK_CTE}
     SELECT stock.code, stock.name, stock.unit, stock.on_hand, stock.on_order, stock.reorder_point, stock.suggested_quantity,
            stock.unit_cost, stock.supplier, s.supplier_id::text AS supplier_id, s.lead_time_days
       FROM stock
       LEFT JOIN suppliers AS s ON s.org_id = $1 AND s.name = stock.supplier
      WHERE stock.state <> 'ok'
      ORDER BY stock.state = 'out' DESC, stock.code LIMIT $2`,
    [orgId, MAX_REVIEW_PRODUCTS + 1],
  );
  const low = rows.slice(0, MAX_REVIEW_PRODUCTS);

  const suppliers = new Map<string, Review["suppliers"][number] & { id: string }>();
  for (const { suggested_quantity: order, unit_cost, supplier, supplier_id, lead_time_days, ...item } of low) {
    if (order === 0 || supplier === null || unit_cost === null) continue;
    const group = suppliers.get(supplier) ?? { id: supplier_id!, supplier, lead_time_days: lead_time_days!, items: [], total: 0, needs_approval: false };
    const cost = Math.round(unit_cost * order * 100) / 100;
    group.items.push({ ...item, order, cost });
    group.total = Math.round((group.total + cost) * 100) / 100;
    suppliers.set(supplier, group);
  }
  const proposals: Review["suppliers"] = [];
  for (const { id, ...group } of suppliers.values()) {
    const upTo = await approvedAtOnceUpTo(db, orgId, id, settings);
    proposals.push({ ...group, needs_approval: upTo <= 0 || group.total > upTo });
  }
  return {
    // Whoever has something that ran out comes first, then the largest order.
    suppliers: proposals.sort((a, b) => Number(b.items.some((i) => i.on_hand <= 0)) - Number(a.items.some((i) => i.on_hand <= 0)) || b.total - a.total),
    no_supplier: low.filter((p) => p.suggested_quantity > 0 && p.supplier === null).map(({ code, name, on_hand }) => ({ code, name, on_hand })),
    on_the_way: low.filter((p) => p.suggested_quantity === 0 && p.on_order > 0).map(({ code, name, on_hand, on_order }) => ({ code, name, on_hand, on_order })),
    more: rows.length > MAX_REVIEW_PRODUCTS,
    currency: settings.currency,
  };
}
