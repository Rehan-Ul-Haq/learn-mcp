// What the order form offers: the company's customers and products.
//
// Fixed SQL, like every query in src/sales/. The company is $1, always from
// the token (ctx.orgId), and row-level security checks it again inside
// forTenant's transaction. $2 is the row limit: one more than the form lists,
// so the tool can tell whether there are more.

// How many of each the form lists. A distributor with more than this needs a
// search box instead of a list; the tool says so (truncated) rather than send
// a huge result into the chat.
export const MAX_FORM_CHOICES = 200;

export const FORM_CUSTOMERS_SQL = `
SELECT name, email, city
  FROM customers
 WHERE org_id = $1
 ORDER BY lower(name), email
 LIMIT $2`;

// list_price is numeric (exact); ::float8 hands it over as a JSON number,
// as the other sales queries do for amounts.
export const FORM_PRODUCTS_SQL = `
SELECT p.name, c.name AS category, p.list_price::float8 AS list_price
  FROM products AS p
  JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
 WHERE p.org_id = $1
 ORDER BY lower(p.name)
 LIMIT $2`;
