-- 0007: STOCK MOVEMENTS: the stockroom's ledger
--
-- One row each time stock goes in or out. Stock on hand is the sum of a
-- product's rows and is stored nowhere, so it can't disagree with its history.
--
-- Rows are only ever added. The server has no right to change or delete one, so
-- a wrong count is put right by a new row that says who corrected it and why.
--
--   received  (+) a delivery, for one line of a purchase order
--   sold      (-) sold to a customer
--   used      (-) used by the company itself
--   returned  (+) a customer brought it back
--   counted   (+/-) the difference between a count and what the ledger said

CREATE TABLE stock_movements (
  org_id       tenant_id   NOT NULL,
  movement_id  bigint      GENERATED ALWAYS AS IDENTITY,
  product_id   bigint      NOT NULL,
  kind         text        NOT NULL CHECK (kind IN ('received', 'sold', 'used', 'returned', 'counted')),
  quantity     integer     NOT NULL,
  reason       text        CHECK (length(reason) BETWEEN 1 AND 300),
  moved_by     text        NOT NULL CHECK (length(moved_by) BETWEEN 1 AND 64),
  moved_at     timestamptz NOT NULL DEFAULT now(),
  order_id     bigint,
  line_no      smallint,
  delivery_ref text        CHECK (delivery_ref ~ '^[A-Z0-9][A-Z0-9 ._/-]{0,39}$'),

  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id),
  -- With the product in the key, a delivery can't be booked against a line for
  -- something else.
  FOREIGN KEY (org_id, order_id, line_no, product_id) REFERENCES purchase_order_lines (org_id, order_id, line_no, product_id),

  CONSTRAINT sign_fits_kind CHECK (CASE
    WHEN kind IN ('received', 'returned') THEN quantity > 0
    WHEN kind IN ('sold', 'used')         THEN quantity < 0
    ELSE quantity <> 0 END),
  CONSTRAINT only_deliveries_name_an_order CHECK (
    (kind = 'received') = (order_id IS NOT NULL)
    AND (order_id IS NULL) = (line_no IS NULL)
    AND (order_id IS NULL) = (delivery_ref IS NULL)),
  CONSTRAINT a_count_says_why CHECK (kind <> 'counted' OR reason IS NOT NULL)
);
CREATE INDEX stock_movements_by_product ON stock_movements (org_id, product_id, moved_at DESC);
-- One delivery note counts once for each line, even if it is sent twice.
CREATE UNIQUE INDEX one_delivery_per_line ON stock_movements (org_id, order_id, line_no, delivery_ref) WHERE kind = 'received';

COMMENT ON TABLE stock_movements IS 'Every change in stock, oldest to newest. On hand = the sum of quantity.';
COMMENT ON COLUMN stock_movements.quantity IS 'Units in (+) or out (-).';
COMMENT ON COLUMN stock_movements.delivery_ref IS 'The number on the supplier''s delivery note.';

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stock_movements FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON stock_movements TO stockroom_app;
