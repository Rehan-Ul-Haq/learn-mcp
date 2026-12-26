-- 0004: THIRD NORMAL FORM (3NF), and the tables the server will use
--
-- The rule: the table is in 2NF, and no non-key column depends on ANOTHER
-- non-key column. Every fact depends on the key, the whole key, and nothing
-- but the key.
--
-- What still breaks it after 2NF:
--   - staging.orders_2nf: customer_name and customer_city depend on
--     customer_email, which is not the key. The chain is
--       order_no -> customer_email -> customer_name, customer_city
--     (a "transitive dependency"). So a customer's details are still copied
--     onto every one of their orders: Bismillah's two cities and Al-Noor's
--     two spellings live here.
--   - staging.order_lines_2nf: line_total depends on unit_price and quantity,
--     which aren't the key. It's arithmetic, so storing it only creates a way
--     for it to be wrong. It is dropped; queries compute unit_price * quantity.
--
-- The fix: customers get their own table, and orders point at them.
--
-- Categories get their own table too. Strictly, product -> category is not
-- a 3NF violation (category depends on the product directly). We do it for
-- the same reason as everything else: a category is a fact of its own. In
-- its own table it is stored once, can exist before any product uses it,
-- and is renamed with one UPDATE. A half-finished rename across many rows is
-- exactly how Green Tea got two categories.
--
-- The copy we keep on purpose: order_items.unit_price.
-- It looks like a copy of products.list_price, and 3NF would say "look it
-- up instead". But it records what the customer PAID on that day. When
-- list_price went up on 1 July, an order from March must still show the
-- March price, or every old invoice and every past month's revenue would
-- silently change. So unit_price stays on the line, deliberately.
--
-- Every table belongs to a company, and the company is in every key (book
-- lesson 19.7):
--   - primary keys are (org_id, <id>), so IDs are unique within a company;
--   - foreign keys include org_id, so a row can only point at a row of the
--     SAME company. An order of company A naming a customer of company B is
--     refused by Postgres itself, whatever the application code does.

-- A domain is a named type with a rule attached. Every org_id column below
-- uses it, so the rule for a company ID is written once: letters, digits,
-- '_' or '-', as Better Auth makes them (the demo companies use readable IDs
-- such as demo_indus_traders).
CREATE DOMAIN tenant_id AS text
  CHECK (VALUE ~ '^[A-Za-z0-9_-]{1,64}$');

CREATE TABLE customers (
  org_id      tenant_id NOT NULL,
  customer_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  -- Stored in lowercase, so the same address can't be two customers.
  email       text   NOT NULL CHECK (email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  city        text   NOT NULL CHECK (btrim(city) <> '' AND length(city) <= 100),
  PRIMARY KEY (org_id, customer_id),
  -- One customer per email, per company. Another company can have a customer
  -- with the same email: City Hostel Mess buys from both demo companies.
  UNIQUE (org_id, email)
);

CREATE TABLE categories (
  org_id      tenant_id NOT NULL,
  category_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 100),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id      tenant_id        NOT NULL,
  product_id  bigint        GENERATED ALWAYS AS IDENTITY,
  category_id bigint        NOT NULL,
  name        text          NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  -- Today's catalog price in rupees: what a NEW order would charge.
  list_price  numeric(10,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  -- The category must exist, in the same company.
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
  org_id      tenant_id NOT NULL,
  order_id    bigint GENERATED ALWAYS AS IDENTITY,
  -- The order number people use (on invoices, in the spreadsheet).
  order_no    text   NOT NULL CHECK (order_no ~ '^[A-Z0-9][A-Z0-9-]{0,29}$'),
  customer_id bigint NOT NULL,
  order_date  date   NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_no),
  -- The customer must exist, in the same company.
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id     tenant_id     NOT NULL,
  order_id   bigint        NOT NULL,
  product_id bigint        NOT NULL,
  quantity   integer       NOT NULL CHECK (quantity > 0 AND quantity <= 10000),
  -- The copy on purpose: the price paid on this order (see the top).
  unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  -- One line per product per order. The key is all three columns.
  PRIMARY KEY (org_id, order_id, product_id),
  -- Deleting an order deletes its lines (they mean nothing without it).
  -- Deleting a product that was ever sold is refused (the default).
  FOREIGN KEY (org_id, order_id)   REFERENCES orders (org_id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Postgres indexes primary keys and UNIQUE columns automatically, but not
-- foreign keys. These make joins fast and let deletes check references
-- without reading whole tables.
CREATE INDEX orders_customer_idx     ON orders (org_id, customer_id);
CREATE INDEX orders_date_idx         ON orders (org_id, order_date);
CREATE INDEX products_category_idx   ON products (org_id, category_id);
CREATE INDEX order_items_product_idx ON order_items (org_id, product_id);


-- Moving the data in, from the 2NF tables. Rows are inserted in a fixed
-- order, so every branch gets the same IDs.

INSERT INTO categories (org_id, name)
SELECT DISTINCT org_id, category FROM staging.products_2nf ORDER BY org_id, category;

INSERT INTO products (org_id, category_id, name, list_price)
SELECT p.org_id, c.category_id, p.product_name, p.list_price
  FROM staging.products_2nf AS p
  JOIN categories AS c ON c.org_id = p.org_id AND c.name = p.category
 ORDER BY p.org_id, p.product_name;

-- One row per customer (per email, per company), which forces the last two
-- decisions the spreadsheet dodged:
--   - name: the spelling used on the most orders wins ('Al-Noor Traders',
--     20 rows, over 'Al Noor Traders', 14).
--   - city: the city on their most recent order wins. A city can really
--     change: Bismillah moved to Islamabad in August, and the October row
--     that still says Rawalpindi is the update someone missed.
INSERT INTO customers (org_id, name, email, city)
SELECT org_id,
       mode() WITHIN GROUP (ORDER BY customer_name),
       lower(customer_email),
       (array_agg(customer_city ORDER BY order_date DESC, order_no DESC))[1]
  FROM staging.orders_2nf
 GROUP BY org_id, lower(customer_email)
 ORDER BY org_id, lower(customer_email);

INSERT INTO orders (org_id, order_no, customer_id, order_date)
SELECT o.org_id, o.order_no, c.customer_id, o.order_date
  FROM staging.orders_2nf AS o
  JOIN customers AS c ON c.org_id = o.org_id AND c.email = lower(o.customer_email)
 ORDER BY o.org_id, o.order_date, o.order_no;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT l.org_id, o.order_id, p.product_id, l.quantity, l.unit_price
  FROM staging.order_lines_2nf AS l
  JOIN orders   AS o ON o.org_id = l.org_id AND o.order_no = l.order_no
  JOIN products AS p ON p.org_id = l.org_id AND p.name = l.product_name;

-- Nothing lost: per company, the same orders, lines and revenue as the
-- original spreadsheet, now computed as unit_price * quantity.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (SELECT org_id, count(DISTINCT order_no) AS orders, sum(line_total) AS revenue
              FROM staging.flat_sales GROUP BY org_id) AS spreadsheet
      FULL JOIN (SELECT o.org_id, count(DISTINCT o.order_id) AS orders, sum(i.unit_price * i.quantity) AS revenue
                   FROM orders AS o JOIN order_items AS i USING (org_id, order_id)
                  GROUP BY o.org_id) AS normalized
     USING (org_id)
     WHERE (spreadsheet.orders, spreadsheet.revenue) IS DISTINCT FROM (normalized.orders, normalized.revenue)
  ) THEN
    RAISE EXCEPTION '3NF: the normalized tables don''t match the spreadsheet''s orders and revenue';
  END IF;
END $$;
