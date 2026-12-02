-- 0005: DESCRIBE THE TABLES IN THE DATABASE ITSELF
--
-- COMMENT ON stores a description with a table or column, inside Postgres.
-- The describe_schema tool reads these comments from the catalog together
-- with the columns and keys, so the explanation the model gives always comes
-- from the database as it really is, not from a copy in the code that could
-- drift. They also show up in the Neon console and in any SQL client.
--
-- Changes no data and no structure.

COMMENT ON TABLE customers IS
  'The businesses that buy from the company: one row per customer, stored once, so a name or city change is one UPDATE.';
COMMENT ON COLUMN customers.email IS
  'How the company tells customers apart: unique within the company, stored in lowercase.';
COMMENT ON COLUMN customers.city IS
  'Where the customer is now. The old spreadsheet repeated this on every order line, and copies disagreed.';

COMMENT ON TABLE categories IS
  'Product groups such as Cooking Oil or Tea & Beverages, stored once so a rename is one UPDATE.';

COMMENT ON TABLE products IS
  'What the company sells: one row per product, in exactly one category.';
COMMENT ON COLUMN products.list_price IS
  'Today''s catalog price in rupees: what a new order would charge. Past orders keep the price they paid (order_items.unit_price).';

COMMENT ON TABLE orders IS
  'One row per order: who ordered and when. Its lines are in order_items.';
COMMENT ON COLUMN orders.order_no IS
  'The order number people use on invoices, such as IT-26-0052. Unique within the company.';

COMMENT ON TABLE order_items IS
  'One row per product on an order. Line totals are not stored: they are unit_price * quantity.';
COMMENT ON COLUMN order_items.unit_price IS
  'The price paid on this order, in rupees: a copy of the list price kept on purpose, so past orders never change when list prices do.';

COMMENT ON TABLE staging.flat_sales IS
  'The original spreadsheet, loaded as it was (not normalized). Kept only so compare_designs can show what normalizing fixed.';
COMMENT ON COLUMN staging.flat_sales.product_name IS
  'Usually one product, but a few phone orders list several in one cell (breaks first normal form).';
COMMENT ON COLUMN staging.flat_sales.line_total IS
  'Stored on every row although it is just unit_price * quantity (breaks third normal form).';

-- Every org_id column has the same meaning, so the domain carries it once.
COMMENT ON DOMAIN tenant_id IS
  'The company (tenant) that owns a row: its Better Auth organization ID.';
