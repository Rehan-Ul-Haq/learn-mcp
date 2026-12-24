-- 0002: FIRST NORMAL FORM (1NF)
--
-- The rule: every cell holds ONE value, there are no repeating groups, and
-- every row can be identified by a key.
--
-- What breaks it in staging.flat_sales:
--   - product_name on 6 phone-order rows holds several products in one cell:
--       'Sella Rice 5kg x2, Daal Masoor 1kg x2, Canola Oil 5L x5'
--     That is a repeating group (product + quantity, repeated) squeezed into
--     one cell. You can't ask "how many bags of Sella Rice did we sell?"
--     without picking the text apart.
--   - category on those rows is a list too: 'Rice & Grains, Pulses, Cooking Oil'.
--   - unit_price and quantity are empty on those rows, because one cell can't
--     hold one price and one quantity for three products.
--   - Nothing in a row identifies it except row_no, the spreadsheet's row
--     number, which says nothing about what the row means.
--
-- The fix: staging.sales_1nf, one row per (order, product), every cell a
-- single value, and a key made of what a row means: the company, the order
-- and the product. Everything else (the repeated customer and product
-- details) stays repeated for now: 1NF only fixes the shape of the cells.
-- 2NF and 3NF deal with the repetition.

CREATE TABLE staging.sales_1nf (
  org_id         text          NOT NULL,
  order_no       text          NOT NULL,
  order_date     date          NOT NULL,
  customer_name  text          NOT NULL,
  customer_email text          NOT NULL,
  customer_city  text          NOT NULL,
  product_name   text          NOT NULL,   -- exactly one product now
  category       text          NOT NULL,   -- exactly one category
  unit_price     numeric(10,2) NOT NULL,   -- never empty any more
  quantity       integer       NOT NULL CHECK (quantity > 0),
  line_total     numeric(12,2) NOT NULL,
  -- One line per product per order, inside one company.
  PRIMARY KEY (org_id, order_no, product_name)
);

-- 1. Rows that already had one product per row move across unchanged.
INSERT INTO staging.sales_1nf
SELECT org_id, order_no, order_date, customer_name, customer_email, customer_city,
       product_name, category, unit_price, quantity, line_total
  FROM staging.flat_sales
 WHERE unit_price IS NOT NULL;

-- 2. Phone-order cells are split into one row per product.
--    'Sella Rice 5kg x2, Daal Masoor 1kg x2' becomes two rows:
--    ('Sella Rice 5kg', 2) and ('Daal Masoor 1kg', 2).
--
--    The cell never recorded each product's price or category, so they are
--    taken from another sale of the same product. The price must come from
--    the same PRICE PERIOD: both companies' price lists changed once this
--    year, on 1 July 2026 (the budget). Taking "the last price charged before
--    this order" is not enough: on 5 July nobody had bought Mango Juice at
--    the new price yet, so it would return the old one. The spreadsheet
--    can't tell us that date; the business can, so it is written here.
INSERT INTO staging.sales_1nf
SELECT cell.org_id, cell.order_no, cell.order_date, cell.customer_name, cell.customer_email, cell.customer_city,
       item.product_name, ref.category, ref.unit_price, item.quantity, ref.unit_price * item.quantity
  FROM staging.flat_sales AS cell
 CROSS JOIN LATERAL (
       -- 'Sella Rice 5kg x2' -> product 'Sella Rice 5kg', quantity 2
       SELECT substring(part FROM '^(.*) x[0-9]+$')       AS product_name,
              substring(part FROM ' x([0-9]+)$')::integer AS quantity
         FROM regexp_split_to_table(cell.product_name, ',\s*') AS part
       ) AS item
 CROSS JOIN LATERAL (
       SELECT one.unit_price, one.category
         FROM staging.flat_sales AS one
        WHERE one.org_id = cell.org_id
          AND one.product_name = item.product_name
          AND one.unit_price IS NOT NULL
          AND (one.order_date >= DATE '2026-07-01') = (cell.order_date >= DATE '2026-07-01')
        ORDER BY abs(one.order_date - cell.order_date), one.order_date DESC
        LIMIT 1
       ) AS ref
 WHERE cell.unit_price IS NULL;

-- 3. Prove nothing was lost or invented. For every company, the split rows
--    must add up to exactly the original totals, cell by cell, and there
--    must be one row per product. If not, this whole migration is undone.
DO $$
DECLARE
  mismatches integer;
BEGIN
  SELECT count(*) INTO mismatches
    FROM (SELECT org_id, order_no, sum(line_total) AS total FROM staging.flat_sales GROUP BY 1, 2) AS before
    FULL JOIN (SELECT org_id, order_no, sum(line_total) AS total FROM staging.sales_1nf GROUP BY 1, 2) AS after
   USING (org_id, order_no)
   WHERE before.total IS DISTINCT FROM after.total;
  IF mismatches > 0 THEN
    RAISE EXCEPTION '1NF: % order(s) no longer add up to the spreadsheet''s totals', mismatches;
  END IF;

  IF EXISTS (SELECT 1 FROM staging.sales_1nf WHERE line_total <> unit_price * quantity) THEN
    RAISE EXCEPTION '1NF: a line total is not its price times its quantity';
  END IF;
END $$;
