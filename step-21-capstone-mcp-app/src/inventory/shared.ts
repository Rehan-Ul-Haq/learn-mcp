// What the inventory modules share: how a function says no, dates in the
// company's time zone, paging, and turning "HNG-075" into one of the company's
// own products.
//
// Every function here and beside it takes a `db` that is already inside
// forTenant() (src/db/tenant.ts), and the company as $1.

import { z } from "zod";
import type { DbClient } from "../db/client";

// A function either did its work, or changed nothing and says why, in words the
// model can act on. It never throws for something the caller can fix: a throw
// inside a transaction is reported as a database failure.
export type Outcome<T> = { ok: true; value: T } | { ok: false; problem: string };
export const done = <T>(value: T): Outcome<T> => ({ ok: true, value });
export const problem = (text: string): Outcome<never> => ({ ok: false, problem: text });

export const MAX_ITEMS = 50; // products in one order, delivery or stock movement
export const MAX_UNITS = 100_000;

// ---- Dates -----------------------------------------------------------------
// "Today" and "late" depend on where the company is, so days are worked out in
// its own time zone (company settings) and compared as YYYY-MM-DD.

export function dayIn(timeZone: string, at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

// ---- Searching and paging --------------------------------------------------

export const DEFAULT_PAGE = 25;
export const MAX_PAGE = 50;

// "Contains this text", for ILIKE: %, _ and \ are escaped, so a search for
// "50%" matches that text and not "50 followed by anything".
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// A cursor holds the last row's own sort values (keyset paging), so a row added
// while someone pages can't make them skip one or see it twice. It is opaque to
// the model but not a secret: an edited one only moves the start within the
// caller's own company.
export function encodeCursor(position: Record<string, string>): string {
  return Buffer.from(JSON.stringify(position)).toString("base64url");
}

export function decodeCursor<T>(shape: z.ZodType<T>, text: string | undefined): Outcome<T | null> {
  if (text === undefined) return done(null);
  try {
    const parsed = shape.safeParse(JSON.parse(Buffer.from(text, "base64url").toString("utf8")));
    if (parsed.success) return done(parsed.data);
  } catch {
    // Not base64url or not JSON: the same answer as below.
  }
  return problem("That cursor isn't one this tool gave out. Pass next_cursor back unchanged, or leave cursor out to start from the first page.");
}

// ---- Naming products -------------------------------------------------------

// People say a code or a name. A code is unique; a name may not be, and then
// the answer lists the codes instead of guessing.
export interface ProductRef {
  id: string; // stays inside the server
  code: string;
  name: string;
  unit: string;
}

export async function findProducts(db: DbClient, orgId: string, refs: string[]): Promise<Outcome<ProductRef[]>> {
  const { rows } = await db.query<ProductRef>(
    `SELECT product_id::text AS id, code, name, unit
       FROM products
      WHERE org_id = $1 AND (code = ANY($2::text[]) OR lower(name) = ANY($3::text[]))
      ORDER BY code`,
    [orgId, refs.map((ref) => ref.toUpperCase()), refs.map((ref) => ref.toLowerCase())],
  );
  const found: ProductRef[] = [];
  const missing: string[] = [];
  for (const ref of refs) {
    const byCode = rows.find((row) => row.code === ref.toUpperCase());
    const byName = rows.filter((row) => row.name.toLowerCase() === ref.toLowerCase());
    if (!byCode && byName.length > 1) {
      return problem(`More than one product is called "${ref}": ${byName.map((row) => row.code).join(", ")}. Use the code.`);
    }
    const match = byCode ?? byName[0];
    if (!match) missing.push(ref);
    else if (found.some((other) => other.id === match.id)) return problem(`${match.code} is listed twice. Give each product once, with its full quantity.`);
    else found.push(match);
  }
  if (missing.length > 0) {
    return problem(`Your company has no product with the code or name ${missing.map((ref) => `"${ref}"`).join(", ")}. Use list_stock to find the right code.`);
  }
  return done(found);
}

// Holds these products until the transaction ends, so two people can't both
// take the last one: the second waits, then sees what the first left. Always in
// the same order, so two orders for the same products can't block each other.
// NO KEY UPDATE, because nothing here changes a product's ID, and a plain
// UPDATE lock would also block everyone who only refers to the product.
export async function lockProducts(db: DbClient, orgId: string, ids: string[]): Promise<void> {
  await db.query(`SELECT 1 FROM products WHERE org_id = $1 AND product_id = ANY($2::bigint[]) ORDER BY product_id FOR NO KEY UPDATE`, [orgId, ids]);
}

export async function onHand(db: DbClient, orgId: string, ids: string[]): Promise<Map<string, number>> {
  const { rows } = await db.query<{ id: string; units: number }>(
    `SELECT product_id::text AS id, sum(quantity)::int AS units
       FROM stock_movements WHERE org_id = $1 AND product_id = ANY($2::bigint[]) GROUP BY product_id`,
    [orgId, ids],
  );
  return new Map(ids.map((id) => [id, rows.find((row) => row.id === id)?.units ?? 0]));
}
