-- 0003: SECOND NORMAL FORM (2NF)
--
-- The rule: the table is in 1NF, and every non-key column depends on the
-- WHOLE key, not just part of it. (It only matters when the key has more
-- than one column, which ours does.)
--
-- The key of staging.sales_1nf is (org_id, order_no, product_name). Ask of
-- each other column: do I need the whole key to know it, or only part?
--
--   column          needs                        so...
--   order_date      org_id, order_no             PART of the key: breaks 2NF
--   customer_name   org_id, order_no             PART: breaks 2NF
--   customer_email  org_id, order_no             PART: breaks 2NF
--   customer_city   org_id, order_no             PART: breaks 2NF
--   category        org_id, product_name         PART: breaks 2NF
--   quantity        the whole key                fine: it's this product on this order
--   unit_price      the whole key                fine: see below
--   line_total      the whole key                fine for 2NF (3NF has a word about it)
--
-- Because order_date depends on the order alone, it is repeated on every
-- line of that order. Because category depends on the product alone, it is
-- repeated on every line that sells that product, which is how Green Tea
-- ended up with two categories.
--
-- unit_price LOOKS like a product fact ("the product's price"), but it
-- isn't one: Basmati Rice sold for Rs 2,450 before 1 July and Rs 2,650
-- after. The price on a line is what THIS order paid, so it needs the whole
-- key and stays on the line. The product gets its own list_price: today's
-- catalog price, the one a new order would use.
--
-- The fix: split by what each column depends on.
--   orders_2nf       key (org_id, order_no):               the order's facts
--   products_2nf     key (org_id, product_name):           the product's facts
--   order_lines_2nf  key (org_id, order_no, product_name): the line's facts

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_no       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_no)
);

CREATE TABLE staging.products_2nf (
  org_id       text          NOT NULL,
  product_name text          NOT NULL,
  category     text          NOT NULL,
  list_price   numeric(10,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_lines_2nf (
  org_id       text          NOT NULL,
  order_no     text          NOT NULL,
  product_name text          NOT NULL,
  unit_price   numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity     integer       NOT NULL CHECK (quantity > 0),
  line_total   numeric(12,2) NOT NULL,
  PRIMARY KEY (org_id, order_no, product_name),
  -- Foreign keys: a line must belong to an order and a product that exist,
  -- in the SAME company (org_id is in both).
  FOREIGN KEY (org_id, order_no)     REFERENCES staging.orders_2nf (org_id, order_no),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

-- Orders: one row per order. Every line of an order carried the same date
-- and customer (we checked), so DISTINCT gives exactly one row per order.
-- If two lines of one order ever disagreed, the primary key would refuse the
-- second row and this migration would stop, instead of picking one quietly.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_no, order_date, customer_name, customer_email, customer_city
  FROM staging.sales_1nf;

-- Products: one row per product, so each product must now have ONE category.
-- The spreadsheet gave Green Tea two ('Tea & Beverages' and 'Beverages').
-- Normalizing forces the decision the spreadsheet let us dodge. The rule:
-- the category used on the most rows wins ('Tea & Beverages', which is also
-- its newest row and where Black Tea and Mango Juice are). In a client
-- project, you'd confirm a rule like this with the client.
--
-- list_price is the price on the product's most recent sale: today's price.
INSERT INTO staging.products_2nf
SELECT org_id,
       product_name,
       mode() WITHIN GROUP (ORDER BY category),
       (array_agg(unit_price ORDER BY order_date DESC, order_no DESC))[1]
  FROM staging.sales_1nf
 GROUP BY org_id, product_name;

-- Lines: just the facts that need the whole key.
INSERT INTO staging.order_lines_2nf
SELECT org_id, order_no, product_name, unit_price, quantity, line_total
  FROM staging.sales_1nf;

-- Nothing lost: the same number of lines and the same revenue per company.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (SELECT org_id, count(*) AS n, sum(line_total) AS total FROM staging.sales_1nf GROUP BY org_id) AS before
      FULL JOIN (SELECT org_id, count(*) AS n, sum(line_total) AS total FROM staging.order_lines_2nf GROUP BY org_id) AS after
     USING (org_id)
     WHERE (before.n, before.total) IS DISTINCT FROM (after.n, after.total)
  ) THEN
    RAISE EXCEPTION '2NF: lines or revenue changed while splitting the table';
  END IF;
END $$;
