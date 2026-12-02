-- The three anomalies of the flat spreadsheet (staging.flat_sales).
-- Run on your step-06-dev branch, in the Neon SQL Editor or any SQL client.
--
-- An anomaly is a normal, everyday change that the table's design turns into
-- wrong data. Every change below is wrapped in BEGIN ... ROLLBACK: it runs,
-- we look at the damage, and the ROLLBACK undoes it, so this file never
-- really changes your data.
--
-- This is not a migration (it changes nothing for good), so it lives in
-- db/demos/, not db/migrations/.


-- =====================================================================
-- 1. UPDATE ANOMALY: one fact is stored many times, so changing it means
--    changing every copy, and missing one leaves the data contradicting
--    itself.
-- =====================================================================

-- 1a. It has already happened. One email, but two cities or two names:
SELECT customer_email,
       array_agg(DISTINCT customer_city) AS cities,
       array_agg(DISTINCT customer_name) AS names,
       count(*)                          AS rows
  FROM staging.flat_sales
 WHERE org_id = 'demo_indus_traders'
 GROUP BY customer_email
HAVING count(DISTINCT customer_city) > 1 OR count(DISTINCT customer_name) > 1;

-- 1b. The same for products: one product, two categories.
SELECT product_name, array_agg(DISTINCT category) AS categories, count(*) AS rows
  FROM staging.flat_sales
 WHERE org_id = 'demo_indus_traders'
 GROUP BY product_name
HAVING count(DISTINCT category) > 1;

-- 1c. Watch it happen. Madina Cash & Carry changes its email address.
--     That is ONE fact, but it is copied onto this many rows:
SELECT count(*) AS rows_holding_madinas_email
  FROM staging.flat_sales
 WHERE org_id = 'demo_indus_traders' AND customer_email = 'purchase@madinacc.example';

BEGIN;
-- Someone updates the rows they can see (this month's orders) and stops.
UPDATE staging.flat_sales
   SET customer_email = 'buying@madinacc.example'
 WHERE org_id = 'demo_indus_traders'
   AND customer_email = 'purchase@madinacc.example'
   AND order_date >= '2026-11-01';
-- Now one customer has two emails, and "how many customers do we have?"
-- (counted by email) is wrong.
SELECT customer_name, customer_email, count(*) AS rows
  FROM staging.flat_sales
 WHERE org_id = 'demo_indus_traders' AND customer_name = 'Madina Cash & Carry'
 GROUP BY customer_name, customer_email;
ROLLBACK;


-- =====================================================================
-- 2. INSERT ANOMALY: you can't record one fact without inventing another.
-- =====================================================================

-- A new customer, Hyderabad Mart, signs up but hasn't ordered yet. There is
-- nowhere to put a customer without an order: every row is an order line,
-- so order_no, order_date and line_total are required. Postgres refuses it:
INSERT INTO staging.flat_sales
  (org_id, row_no, customer_name, customer_email, customer_city, product_name, category, line_total)
VALUES
  ('demo_indus_traders', 10000, 'Hyderabad Mart', 'hello@hydmart.example', 'Hyderabad', '-', '-', 0);
-- ERROR: null value in column "order_no" violates not-null constraint.
-- The only way round it is a fake order, and fake orders then count in
-- every total. The same goes for a new product that hasn't sold yet.


-- =====================================================================
-- 3. DELETE ANOMALY: deleting one fact deletes others you wanted to keep.
-- =====================================================================

-- Facts that live on a single row are one delete away from disappearing:
SELECT 'customer' AS kind, customer_name AS name, count(*) AS rows
  FROM staging.flat_sales WHERE org_id = 'demo_indus_traders'
 GROUP BY customer_name HAVING count(*) = 1
UNION ALL
SELECT 'product', product_name, count(*)
  FROM staging.flat_sales WHERE org_id = 'demo_indus_traders' AND unit_price IS NOT NULL
 GROUP BY product_name HAVING count(*) = 1;

BEGIN;
-- Shalimar Banquet Hall cancels its only order, so its line is deleted...
DELETE FROM staging.flat_sales
 WHERE org_id = 'demo_indus_traders' AND customer_name = 'Shalimar Banquet Hall';
-- ...and with it, the only record that Shalimar exists, where it is and how
-- to email it. We lost a customer by cancelling an order.
SELECT count(*) AS rows_that_still_know_shalimar
  FROM staging.flat_sales
 WHERE org_id = 'demo_indus_traders' AND customer_email = 'bookings@shalimarbanquet.example';
ROLLBACK;

-- After the ROLLBACK, Shalimar is back:
SELECT count(*) AS shalimar_rows_after_rollback
  FROM staging.flat_sales
 WHERE org_id = 'demo_indus_traders' AND customer_email = 'bookings@shalimarbanquet.example';
