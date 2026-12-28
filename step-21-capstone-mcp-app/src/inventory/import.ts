// Saving a whole list at once: products, supplier prices or a stock count.
//
// planImport() reads and checks everything and changes nothing, so the person
// confirms real numbers. applyImport() plans again inside the transaction that
// saves, because the data may have moved on, and saves every row or none.
// A few statements for the whole list, not one for each row.

import type { DbClient } from "../db/client";
import { applyCounts } from "./stock";
import { type BadRow, badRows, type ListKind, type ListRow, readList } from "./csv";
import { done, onHand, type Outcome } from "./shared";

// What a list would do. A row lost or changed on its way through the chat shows
// up in `total`, which the person can compare with their spreadsheet.
export interface ImportSummary {
  rows: number;
  added: number;
  changed: number;
  unchanged: number;
  total: number;
  total_of: string; // what `total` adds up
}

type Plan =
  | { list: "products"; rows: ListRow<"products">[]; summary: ImportSummary }
  | { list: "supplier_prices"; rows: (ListRow<"supplier_prices"> & { supplier_id: string; product_id: string })[]; summary: ImportSummary }
  | { list: "stock_count"; rows: (ListRow<"stock_count"> & { product_id: string })[]; summary: ImportSummary };

export async function planImport(db: DbClient, orgId: string, list: ListKind, csv: string): Promise<Outcome<Plan>> {
  switch (list) {
    case "products":
      return planProducts(db, orgId, csv);
    case "supplier_prices":
      return planPrices(db, orgId, csv);
    case "stock_count":
      return planCount(db, orgId, csv);
  }
}

async function planProducts(db: DbClient, orgId: string, csv: string): Promise<Outcome<Plan>> {
  const read = readList("products", csv);
  if (!read.ok) return read;
  const { rows: existing } = await db.query<{ code: string; name: string; category: string | null; unit: string; reorder_point: number; target_level: number }>(
    `SELECT code, name, category, unit, reorder_point, target_level FROM products WHERE org_id = $1 AND code = ANY($2::text[])`,
    [orgId, read.value.map((row) => row.code)],
  );
  const now = new Map(existing.map((row) => [row.code, row]));
  const same = (row: ListRow<"products">) => {
    const old = now.get(row.code);
    return (
      old !== undefined &&
      old.name === row.name &&
      old.category === row.category &&
      old.unit === row.unit &&
      old.reorder_point === row.reorder_point &&
      old.target_level === row.target_level
    );
  };
  const summary = summarise(read.value, (row) => now.has(row.code), same, "target levels", (row) => row.target_level);
  return done({ list: "products", rows: read.value, summary });
}

async function planPrices(db: DbClient, orgId: string, csv: string): Promise<Outcome<Plan>> {
  const read = readList("supplier_prices", csv);
  if (!read.ok) return read;
  const suppliers = await db.query<{ id: string; name: string }>(
    `SELECT supplier_id::text AS id, lower(name) AS name FROM suppliers WHERE org_id = $1 AND lower(name) = ANY($2::text[])`,
    [orgId, read.value.map((row) => row.supplier.toLowerCase())],
  );
  const supplierIds = new Map(suppliers.rows.map((row) => [row.name, row.id]));
  const productIds = await idsOf(db, orgId, read.value);
  const bad: BadRow[] = [];
  const rows = read.value.map((row) => {
    const supplier_id = supplierIds.get(row.supplier.toLowerCase());
    const product_id = productIds.get(row.code);
    if (supplier_id === undefined) bad.push({ rowNo: row.rowNo, problem: `your company has no supplier called "${row.supplier}". Add it with save_supplier first` });
    if (product_id === undefined) bad.push({ rowNo: row.rowNo, problem: noProduct(row.code) });
    return { ...row, supplier_id: supplier_id ?? "", product_id: product_id ?? "" };
  });
  if (bad.length > 0) return badRows(bad);

  const { rows: existing } = await db.query<{ pair: string; unit_cost: number; min_order: number; supplier_code: string | null }>(
    `SELECT supplier_id || ' ' || product_id AS pair, unit_cost::float8 AS unit_cost, min_order, supplier_code
       FROM supplier_products WHERE org_id = $1 AND product_id = ANY($2::bigint[])`,
    [orgId, rows.map((row) => row.product_id)],
  );
  const now = new Map(existing.map((row) => [row.pair, row]));
  const old = (row: (typeof rows)[number]) => now.get(`${row.supplier_id} ${row.product_id}`);
  const same = (row: (typeof rows)[number]) =>
    old(row)?.unit_cost === row.unit_cost && old(row)?.min_order === row.min_order && old(row)?.supplier_code === row.supplier_code;
  const summary = summarise(rows, (row) => old(row) !== undefined, same, "unit costs", (row) => row.unit_cost);
  return done({ list: "supplier_prices", rows, summary });
}

async function planCount(db: DbClient, orgId: string, csv: string): Promise<Outcome<Plan>> {
  const read = readList("stock_count", csv);
  if (!read.ok) return read;
  const productIds = await idsOf(db, orgId, read.value);
  const missing = read.value.filter((row) => !productIds.has(row.code));
  if (missing.length > 0) return badRows(missing.map((row) => ({ rowNo: row.rowNo, problem: noProduct(row.code) })));
  const rows = read.value.map((row) => ({ ...row, product_id: productIds.get(row.code)! }));
  const now = await onHand(db, orgId, rows.map((row) => row.product_id));
  const summary = summarise(rows, () => true, (row) => now.get(row.product_id) === row.counted, "units counted", (row) => row.counted);
  return done({ list: "stock_count", rows, summary });
}

const noProduct = (code: string) => `your company has no product ${code}. Add it with save_product or a products list first`;

async function idsOf(db: DbClient, orgId: string, rows: { code: string }[]): Promise<Map<string, string>> {
  const found = await db.query<{ id: string; code: string }>(
    `SELECT product_id::text AS id, code FROM products WHERE org_id = $1 AND code = ANY($2::text[])`,
    [orgId, rows.map((row) => row.code)],
  );
  return new Map(found.rows.map((row) => [row.code, row.id]));
}

function summarise<T>(rows: T[], exists: (row: T) => boolean, same: (row: T) => boolean, total_of: string, amount: (row: T) => number): ImportSummary {
  const unchanged = rows.filter((row) => exists(row) && same(row)).length;
  const added = rows.filter((row) => !exists(row)).length;
  const total = Math.round(rows.reduce((sum, row) => sum + amount(row) * 100, 0)) / 100;
  return { rows: rows.length, added, changed: rows.length - added - unchanged, unchanged, total, total_of };
}

// ---- Saving ----------------------------------------------------------------

export async function applyImport(
  db: DbClient,
  who: { orgId: string; userId: string },
  input: { list: ListKind; csv: string },
): Promise<Outcome<ImportSummary>> {
  const planned = await planImport(db, who.orgId, input.list, input.csv);
  if (!planned.ok) return planned;
  const plan = planned.value;
  switch (plan.list) {
    case "products":
      await db.query(
        `INSERT INTO products (org_id, code, name, category, unit, reorder_point, target_level)
         SELECT $1::text, n.code, n.name, n.category, n.unit, n.reorder_point, n.target_level
           FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::int[], $7::int[])
                AS n(code, name, category, unit, reorder_point, target_level)
          ORDER BY n.code
         ON CONFLICT (org_id, code) DO UPDATE
            SET name = excluded.name, category = excluded.category, unit = excluded.unit,
                reorder_point = excluded.reorder_point, target_level = excluded.target_level, updated_at = now()`,
        [
          who.orgId,
          plan.rows.map((row) => row.code),
          plan.rows.map((row) => row.name),
          plan.rows.map((row) => row.category),
          plan.rows.map((row) => row.unit),
          plan.rows.map((row) => row.reorder_point),
          plan.rows.map((row) => row.target_level),
        ],
      );
      break;
    case "supplier_prices":
      await db.query(
        `INSERT INTO supplier_products (org_id, supplier_id, product_id, unit_cost, min_order, supplier_code)
         SELECT $1::text, n.supplier_id, n.product_id, n.unit_cost, n.min_order, n.supplier_code
           FROM unnest($2::bigint[], $3::bigint[], $4::numeric[], $5::int[], $6::text[])
                AS n(supplier_id, product_id, unit_cost, min_order, supplier_code)
          ORDER BY n.product_id, n.supplier_id
         ON CONFLICT (org_id, supplier_id, product_id) DO UPDATE
            SET unit_cost = excluded.unit_cost, min_order = excluded.min_order, supplier_code = excluded.supplier_code, updated_at = now()`,
        [
          who.orgId,
          plan.rows.map((row) => row.supplier_id),
          plan.rows.map((row) => row.product_id),
          plan.rows.map((row) => row.unit_cost),
          plan.rows.map((row) => row.min_order),
          plan.rows.map((row) => row.supplier_code),
        ],
      );
      // A product with no preferred supplier gets the first one listed for it.
      await db.query(
        `UPDATE products AS p SET preferred_supplier_id = n.supplier_id
           FROM (SELECT DISTINCT ON (product_id) product_id, supplier_id
                   FROM unnest($2::bigint[], $3::bigint[]) WITH ORDINALITY AS list(supplier_id, product_id, row_no)
                  ORDER BY product_id, row_no) AS n
          WHERE p.org_id = $1 AND p.product_id = n.product_id AND p.preferred_supplier_id IS NULL`,
        [who.orgId, plan.rows.map((row) => row.supplier_id), plan.rows.map((row) => row.product_id)],
      );
      break;
    case "stock_count":
      await applyCounts(db, who, plan.rows.map((row) => ({ id: row.product_id, counted: row.counted })), "Stock count, from a list");
      break;
  }
  return done(plan.summary);
}
