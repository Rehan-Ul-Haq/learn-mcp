-- 0013: IMPORT ROW PROBLEM: the kind of problem behind a failed row
--
-- Each failed row's reason names its own order and row ("Order A-1002 not
-- imported: row 7 has quantity "12x" ..."), which is what the user needs to
-- fix it, but no two reasons are alike, so they can't be counted. The problem
-- is a short, fixed kind of failure, so get_import_status can summarize
-- hundreds of failed rows in a few lines ("unknown product: 212 rows").
--
-- A column added in a new migration, not an edit to 0012: 0012 has already
-- run on this step's branches, and an applied migration is never changed
-- (scripts/migrations.ts refuses an edited one, by its checksum).

ALTER TABLE order_import_rows
  ADD COLUMN problem text CHECK (problem IN (
    'bad_date', 'future_date', 'too_old', 'missing_field', 'bad_quantity', 'mixed_order', 'repeated_product',
    'unknown_customer', 'ambiguous_customer', 'unknown_product', 'ambiguous_product',
    'refused', 'dead_letter'
  ));

-- Failed rows recorded before this column existed get a kind from their reason.
UPDATE order_import_rows SET problem = CASE
  WHEN reason LIKE 'Not imported: the server couldn''t process%' THEN 'dead_letter'
  WHEN reason LIKE 'Not imported:%' THEN 'refused'
  WHEN reason LIKE '%which is in the future%' THEN 'future_date'
  WHEN reason LIKE '%check the year%' THEN 'too_old'
  WHEN reason LIKE '%order_date%' THEN 'bad_date'
  WHEN reason LIKE '%quantity%' THEN 'bad_quantity'
  WHEN reason LIKE '%has no customer%' OR reason LIKE '%has no product%' THEN 'missing_field'
  WHEN reason LIKE '%needs the same%' THEN 'mixed_order'
  WHEN reason LIKE '%appears on more than one line%' THEN 'repeated_product'
  WHEN reason LIKE '%More than one of your customers%' THEN 'ambiguous_customer'
  WHEN reason LIKE '%no customer%' THEN 'unknown_customer'
  WHEN reason LIKE '%More than one product%' THEN 'ambiguous_product'
  ELSE 'unknown_product'
END
WHERE status = 'failed';

-- From now on: a failed row always has its kind, a saved row never does.
ALTER TABLE order_import_rows
  ADD CONSTRAINT order_import_rows_problem CHECK ((status = 'failed') = (problem IS NOT NULL));

COMMENT ON COLUMN order_import_rows.problem IS 'For a failed row, the kind of problem (bad_quantity, unknown_product, refused, ...), so failures can be counted. NULL for a saved row.';
