// Products and suppliers: reading them, adding them, and changing them.

import type { DbClient } from "../db/client";
import { containsPattern, done, findProducts, type Outcome, problem, type ProductRef } from "./shared";

// ---- Suppliers -------------------------------------------------------------

export interface Supplier {
  name: string;
  email: string | null;
  phone: string | null;
  lead_time_days: number;
  payment_terms: string | null;
  notes: string | null;
}
export interface SupplierRow extends Supplier {
  products: number;
  open_orders: number;
  late_orders: number;
}
const SUPPLIER_COLUMNS = "s.name, s.email, s.phone, s.lead_time_days, s.payment_terms, s.notes";

export async function listSuppliers(
  db: DbClient,
  orgId: string,
  filter: { search?: string; product?: string; after?: string; limit: number; today: string },
): Promise<{ rows: SupplierRow[]; more: boolean }> {
  const { rows } = await db.query<SupplierRow>(
    `SELECT ${SUPPLIER_COLUMNS},
            (SELECT count(*)::int FROM supplier_products AS sp WHERE sp.org_id = s.org_id AND sp.supplier_id = s.supplier_id) AS products,
            count(o.order_id)::int AS open_orders,
            count(*) FILTER (WHERE o.expected_on < $5::date)::int AS late_orders
       FROM suppliers AS s
       LEFT JOIN purchase_orders AS o
              ON o.org_id = s.org_id AND o.supplier_id = s.supplier_id AND o.status IN ('awaiting_approval', 'approved', 'sent')
      WHERE s.org_id = $1
        AND ($2::text IS NULL OR s.name ILIKE $2)
        AND ($3::text IS NULL OR EXISTS (
              SELECT 1 FROM supplier_products AS x JOIN products AS p ON p.org_id = x.org_id AND p.product_id = x.product_id
               WHERE x.org_id = s.org_id AND x.supplier_id = s.supplier_id AND (p.code ILIKE $3 OR p.name ILIKE $3)))
        AND ($4::text IS NULL OR lower(s.name) > $4)
      GROUP BY s.org_id, s.supplier_id
      ORDER BY lower(s.name) LIMIT $6`,
    [
      orgId,
      filter.search ? containsPattern(filter.search) : null,
      filter.product ? containsPattern(filter.product) : null,
      filter.after ?? null,
      filter.today,
      filter.limit + 1,
    ],
  );
  return { rows: rows.slice(0, filter.limit), more: rows.length > filter.limit };
}

export async function findSupplier(db: DbClient, orgId: string, name: string): Promise<(Supplier & { id: string }) | null> {
  const { rows } = await db.query<Supplier & { id: string }>(
    `SELECT s.supplier_id::text AS id, ${SUPPLIER_COLUMNS} FROM suppliers AS s WHERE s.org_id = $1 AND lower(s.name) = lower($2)`,
    [orgId, name],
  );
  return rows[0] ?? null;
}

export const noSupplier = (name: string) =>
  problem(`Your company has no supplier called "${name}". Use list_suppliers to see the names, or ask a manager to add it with save_supplier.`);

export type SupplierChanges = Partial<Supplier> & { name: string; new_name?: string };

// Changing something needs the person's confirmation, and adding it doesn't. The
// tool looks first to know which it is, then says so here: if somebody adds the
// same thing in between, it isn't changed without anyone having agreed to it.
export type SaveMode = "add" | "change";
const nowExists = (what: string, look: string) => problem(`Somebody else just added ${what}, so nothing was saved. Look at it with ${look} first.`);

// Adds the supplier, or changes only the fields given. null clears a field.
export async function saveSupplier(db: DbClient, orgId: string, input: SupplierChanges, mode: SaveMode): Promise<Outcome<{ created: boolean; supplier: Supplier }>> {
  const current = await findSupplier(db, orgId, input.name);
  if (current === null) {
    if (input.new_name !== undefined) return problem(`Your company has no supplier called "${input.name}", so it can't be renamed.`);
    const { rows } = await db.query<Supplier>(
      `INSERT INTO suppliers AS s (org_id, name, email, phone, lead_time_days, payment_terms, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING ${SUPPLIER_COLUMNS}`,
      [orgId, input.name, input.email ?? null, input.phone ?? null, input.lead_time_days ?? 7, input.payment_terms ?? null, input.notes ?? null],
    );
    if (rows.length === 0) return nowExists(`"${input.name}"`, "list_suppliers");
    return done({ created: true, supplier: rows[0] });
  }
  if (mode === "add") return nowExists(`"${input.name}"`, "list_suppliers");
  const next = { ...current, ...withoutUndefined(input), name: input.new_name ?? current.name };
  if (next.name.toLowerCase() !== current.name.toLowerCase() && (await findSupplier(db, orgId, next.name))) {
    return problem(`Your company already has a supplier called "${next.name}".`);
  }
  const { rows } = await db.query<Supplier>(
    `UPDATE suppliers AS s SET name = $3, email = $4, phone = $5, lead_time_days = $6, payment_terms = $7, notes = $8, updated_at = now()
      WHERE s.org_id = $1 AND s.supplier_id = $2 RETURNING ${SUPPLIER_COLUMNS}`,
    [orgId, current.id, next.name, next.email, next.phone, next.lead_time_days, next.payment_terms, next.notes],
  );
  return done({ created: false, supplier: rows[0] });
}

// ---- Products --------------------------------------------------------------

export interface Price {
  supplier: string;
  unit_cost: number;
  min_order: number;
  supplier_code: string | null;
  lead_time_days: number;
  preferred: boolean;
}
export interface Product {
  code: string;
  name: string;
  category: string | null;
  unit: string;
  reorder_point: number;
  target_level: number;
}

export async function pricesOf(db: DbClient, orgId: string, productId: string): Promise<Price[]> {
  const { rows } = await db.query<Price>(
    `SELECT s.name AS supplier, sp.unit_cost::float8 AS unit_cost, sp.min_order, sp.supplier_code, s.lead_time_days,
            p.preferred_supplier_id IS NOT DISTINCT FROM sp.supplier_id AS preferred
       FROM supplier_products AS sp
       JOIN suppliers AS s ON s.org_id = sp.org_id AND s.supplier_id = sp.supplier_id
       JOIN products  AS p ON p.org_id = sp.org_id AND p.product_id = sp.product_id
      WHERE sp.org_id = $1 AND sp.product_id = $2
      ORDER BY preferred DESC, sp.unit_cost, s.name`,
    [orgId, productId],
  );
  return rows;
}

export interface Movement {
  at: Date;
  kind: string;
  change: number;
  reason: string | null;
  by: string; // a user ID, for the tool to turn into a name
  order_no: string | null;
}
export async function recentMovements(db: DbClient, orgId: string, productId: string, limit = 10): Promise<Movement[]> {
  const { rows } = await db.query<Movement>(
    `SELECT m.moved_at AS at, m.kind, m.quantity AS change, m.reason, m.moved_by AS by, o.order_no
       FROM stock_movements AS m
       LEFT JOIN purchase_orders AS o ON o.org_id = m.org_id AND o.order_id = m.order_id
      WHERE m.org_id = $1 AND m.product_id = $2
      ORDER BY m.moved_at DESC, m.movement_id DESC LIMIT $3`,
    [orgId, productId, limit],
  );
  return rows;
}

export async function productByCode(db: DbClient, orgId: string, code: string): Promise<(Product & { id: string }) | null> {
  const { rows } = await db.query<Product & { id: string }>(
    `SELECT product_id::text AS id, code, name, category, unit, reorder_point, target_level FROM products WHERE org_id = $1 AND code = $2`,
    [orgId, code],
  );
  return rows[0] ?? null;
}

export interface ProductChanges {
  code: string;
  name?: string;
  category?: string | null;
  unit?: string;
  reorder_point?: number;
  target_level?: number;
  prices?: { supplier: string; unit_cost: number; min_order?: number; supplier_code?: string | null }[];
  preferred_supplier?: string;
}

// Adds the product, or changes only what is given. Its prices are added or
// replaced one supplier at a time; suppliers not named keep theirs. The first
// supplier a product gets becomes the preferred one.
export async function saveProduct(db: DbClient, orgId: string, input: ProductChanges, mode: SaveMode): Promise<Outcome<{ created: boolean; product: ProductRef }>> {
  // Everything that can be wrong is checked before anything is written.
  const current = await productByCode(db, orgId, input.code);
  if (current !== null && mode === "add") return nowExists(input.code, "get_product");
  if (current === null && (input.name === undefined || input.unit === undefined)) {
    return problem(`${input.code} would be a new product, so it needs at least a name and a unit (such as piece, box or metre).`);
  }
  const next = { category: null, reorder_point: 0, target_level: 0, ...current, ...withoutUndefined(input) };
  // Someone who gives only a reorder point means "keep at least this many".
  if (input.target_level === undefined && next.target_level < next.reorder_point) next.target_level = next.reorder_point;
  if (next.target_level < next.reorder_point) {
    return problem(`The target level (${next.target_level}) can't be below the reorder point (${next.reorder_point}).`);
  }
  const sellers: { id: string; unit_cost: number; min_order: number | null; supplier_code: string | null; keepCode: boolean }[] = [];
  for (const price of input.prices ?? []) {
    const supplier = await findSupplier(db, orgId, price.supplier);
    if (supplier === null) return noSupplier(price.supplier);
    if (sellers.some((s) => s.id === supplier.id)) return problem(`"${price.supplier}" is listed twice.`);
    sellers.push({ id: supplier.id, unit_cost: price.unit_cost, min_order: price.min_order ?? null, supplier_code: price.supplier_code ?? null, keepCode: price.supplier_code === undefined });
  }
  let preferred: string | null = null;
  if (input.preferred_supplier !== undefined) {
    const supplier = await findSupplier(db, orgId, input.preferred_supplier);
    if (supplier === null) return noSupplier(input.preferred_supplier);
    const sells = sellers.some((s) => s.id === supplier.id) || (current !== null && (await pricesOf(db, orgId, current.id)).some((p) => p.supplier === supplier.name));
    if (!sells) return problem(`"${supplier.name}" has no price for ${input.code}, so it can't be the preferred supplier. Give its price as well.`);
    preferred = supplier.id;
  }

  const saved = await db.query<ProductRef>(
    current === null
      ? `INSERT INTO products (org_id, code, name, category, unit, reorder_point, target_level)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING product_id::text AS id, code, name, unit`
      : `UPDATE products SET name = $3, category = $4, unit = $5, reorder_point = $6, target_level = $7, updated_at = now()
          WHERE org_id = $1 AND code = $2 RETURNING product_id::text AS id, code, name, unit`,
    [orgId, input.code, next.name, next.category, next.unit, next.reorder_point, next.target_level],
  );
  if (saved.rows.length === 0) return nowExists(input.code, "get_product");
  const product = saved.rows[0];
  for (const s of sellers) {
    await db.query(
      `INSERT INTO supplier_products AS sp (org_id, supplier_id, product_id, unit_cost, min_order, supplier_code)
       VALUES ($1, $2, $3, $4, coalesce($5::int, 1), $6)
       ON CONFLICT (org_id, supplier_id, product_id) DO UPDATE
          SET unit_cost = excluded.unit_cost, min_order = coalesce($5::int, sp.min_order),
              supplier_code = CASE WHEN $7::boolean THEN sp.supplier_code ELSE excluded.supplier_code END, updated_at = now()`,
      [orgId, s.id, product.id, s.unit_cost, s.min_order, s.supplier_code, s.keepCode],
    );
  }
  const choice = preferred ?? sellers[0]?.id;
  if (choice !== undefined) {
    await db.query(
      `UPDATE products SET preferred_supplier_id = $3 WHERE org_id = $1 AND product_id = $2 AND ($4::boolean OR preferred_supplier_id IS NULL)`,
      [orgId, product.id, choice, preferred !== null],
    );
  }
  return done({ created: current === null, product });
}

export async function findProduct(db: DbClient, orgId: string, ref: string): Promise<Outcome<ProductRef>> {
  const found = await findProducts(db, orgId, [ref]);
  return found.ok ? done(found.value[0]) : found;
}

// undefined means "leave it as it is"; null means "clear it", and stays.
function withoutUndefined<T extends object>(changes: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };
}
