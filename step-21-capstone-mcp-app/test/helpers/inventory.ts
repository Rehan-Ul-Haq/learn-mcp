// Companies with stock, for tests that aren't about signing in. They are made up
// on the spot and deleted afterwards.

import { seedCompany } from "../../scripts/seed-company";
import type { SampleName } from "../../scripts/seed-data";
import { forTenant } from "../../src/db/tenant";
import type { DbClient } from "../../src/db/client";
import type { Actor } from "../../src/inventory/orders";
import type { Outcome } from "../../src/inventory/shared";
import { withOwnerDb } from "./db";

// Every table with an org_id, in an order that lets a company be deleted.
export const TENANT_TABLES = [
  "order_reminders",
  "stock_movements",
  "purchase_order_lines",
  "purchase_orders",
  "supplier_products",
  "products",
  "suppliers",
  "company_settings",
  "reorder_rules",
  "used_confirmations",
  "audit_log",
];

export const newActor = (): Actor => ({ orgId: `test_${crypto.randomUUID()}`, userId: `user_${crypto.randomUUID().slice(0, 8)}` });

export async function seed(orgId: string, sample: SampleName): Promise<void> {
  await withOwnerDb((db) => seedCompany(db, orgId, sample));
}

export async function deleteCompanies(orgIds: string[]): Promise<void> {
  await withOwnerDb(async (db) => {
    await db.query("UPDATE products SET preferred_supplier_id = NULL WHERE org_id = ANY($1)", [orgIds]);
    for (const table of TENANT_TABLES) await db.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [orgIds]);
  });
}

// Runs one of the inventory functions the way a tool does, and returns its
// value, or fails with its reason.
export async function run<T>(who: { orgId: string }, work: (db: DbClient) => Promise<Outcome<T>>): Promise<T> {
  const result = await forTenant(who, work, { write: true });
  if (!result.ok) throw new Error(result.problem);
  return result.value;
}

// The reason it said no, or a failure if it didn't.
export async function reason<T>(who: { orgId: string }, work: (db: DbClient) => Promise<Outcome<T>>): Promise<string> {
  const result = await forTenant(who, work, { write: true });
  if (result.ok) throw new Error(`It should have been refused, but answered ${JSON.stringify(result.value)}`);
  return result.problem;
}
