// The fixed SQL and the cursor behind list_orders.
//
// Like the business questions (questions.ts), the model never writes SQL: it
// picks filters, and they travel as query PARAMETERS, so they can't change
// what the query does. The company is always $1, from the verified token.
//
// Paging uses a cursor (keyset pagination), not OFFSET:
//   - Orders are listed newest first, by (order_date, order_no). order_no
//     breaks ties, because many orders share a date, and it is unique within
//     a company, so every order has exactly one place in the list.
//   - The cursor is the last order of the page. The next page starts strictly
//     after it: `(order_date, order_no) < (cursor date, cursor order_no)`.
//     An order added while someone pages can't shift the pages and make
//     them see a row twice or skip one, which OFFSET would.
//   - The cursor holds the date and order_no, never order_id. order_id comes
//     from one sequence shared by every company, so its gaps would tell a
//     company how many orders the others place.

import { z } from "zod";

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;
// Long enough for a name, a city or part of an email; short enough that a
// search can't be used to send the database something huge.
export const MAX_SEARCH_LENGTH = 100;

// Parameters, in order:
//   $1  the company (org_id), from the verified token
//   $2  first day to include, or null      $3  last day to include, or null
//   $4  customer pattern (ILIKE), or null  $5  product pattern (ILIKE), or null
//   $6  cursor's order_date, or null       $7  cursor's order_no, or null
//   $8  how many rows to read (one more than the page, to know if more exist)
export const LIST_ORDERS_SQL = `
SELECT o.order_no,
       to_char(o.order_date, 'YYYY-MM-DD')        AS order_date,
       cu.name                                    AS customer,
       cu.city,
       count(*)::int                              AS lines,
       sum(i.quantity)::int                       AS units,
       sum(i.quantity * i.unit_price)::float8     AS total
  FROM orders AS o
  JOIN customers   AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
  JOIN order_items AS i  ON i.org_id = o.org_id  AND i.order_id = o.order_id
 WHERE o.org_id = $1
   AND ($2::date IS NULL OR o.order_date >= $2::date)
   AND ($3::date IS NULL OR o.order_date <= $3::date)
   AND ($4::text IS NULL OR cu.name ILIKE $4 OR cu.email ILIKE $4)
   AND ($5::text IS NULL OR EXISTS (
         SELECT 1
           FROM order_items AS fi
           JOIN products AS p ON p.org_id = fi.org_id AND p.product_id = fi.product_id
          WHERE fi.org_id = o.org_id AND fi.order_id = o.order_id AND p.name ILIKE $5))
   AND ($6::date IS NULL OR (o.order_date, o.order_no) < ($6::date, $7::text))
 GROUP BY o.org_id, o.order_id, o.order_no, o.order_date, cu.name, cu.city
 ORDER BY o.order_date DESC, o.order_no DESC
 LIMIT $8`;

// "Contains this text", for ILIKE. %, _ and \ are wildcards or the escape
// character in a LIKE pattern, so a search for "50%" must match the text
// "50%", not "50 followed by anything". Each is escaped with a backslash.
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// The cursor: where the next page starts. It is opaque to the model (base64url
// text it hands back unchanged), but not a secret: it only holds the date and
// order number of the page's last order, which the model already saw. A
// cursor someone edits can only move the start within their own company's
// orders, because the company still comes from the token.
const cursorShape = z.strictObject({
  d: z.iso.date(),
  n: z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,29}$/), // the same rule as orders.order_no
});
export type Cursor = z.infer<typeof cursorShape>;

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

// Returns null for anything that isn't a cursor this tool made.
export function decodeCursor(text: string): Cursor | null {
  try {
    const parsed = cursorShape.safeParse(JSON.parse(Buffer.from(text, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
