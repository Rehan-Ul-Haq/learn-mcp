-- 0006: PURCHASE ORDERS
--
--   awaiting_approval ─► approved ─► sent ─► received
--          └────────────────┴──────────┴───► cancelled
--
-- An order up to the company's limit is approved when it is raised; a larger one
-- waits for a manager. The checks below make a half-recorded step impossible: an
-- order can't be 'sent' without saying who sent it and when it is due.
--
-- What was ordered never changes. The server may update an order's progress, but
-- it has no right to change its supplier or its lines, so nobody can approve one
-- order and then find it has become another. A mistake is cancelled and raised
-- again.

CREATE TABLE purchase_orders (
  org_id        tenant_id   NOT NULL,
  order_id      bigint      GENERATED ALWAYS AS IDENTITY,
  order_no      text        NOT NULL CHECK (order_no ~ '^PO-[0-9]{6}-[0-9A-Z]{5}$'),
  supplier_id   bigint      NOT NULL,
  notes         text        CHECK (length(notes) BETWEEN 1 AND 1000),
  raised_by     text        NOT NULL CHECK (length(raised_by) BETWEEN 1 AND 64),
  raised_at     timestamptz NOT NULL DEFAULT now(),
  -- The day in the company's own time zone: what the daily limit counts by.
  raised_on     date        NOT NULL,

  status        text        NOT NULL CHECK (status IN ('awaiting_approval', 'approved', 'sent', 'received', 'cancelled')),
  approval      text        CHECK (approval IN ('within_limit', 'manager')),
  approved_by   text        CHECK (length(approved_by) BETWEEN 1 AND 64),
  approved_at   timestamptz,
  sent_by       text        CHECK (length(sent_by) BETWEEN 1 AND 64),
  sent_at       timestamptz,
  expected_on   date,
  received_at   timestamptz,
  cancelled_by  text        CHECK (length(cancelled_by) BETWEEN 1 AND 64),
  cancelled_at  timestamptz,
  cancel_reason text        CHECK (length(cancel_reason) BETWEEN 1 AND 300),

  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_no),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id),

  CONSTRAINT approval_is_whole  CHECK ((approval IS NULL) = (approved_at IS NULL)),
  CONSTRAINT manager_is_named   CHECK ((approval IS NOT DISTINCT FROM 'manager') = (approved_by IS NOT NULL)),
  CONSTRAINT waiting_has_none   CHECK (status <> 'awaiting_approval' OR approval IS NULL),
  CONSTRAINT approved_before    CHECK (status NOT IN ('approved', 'sent', 'received') OR approval IS NOT NULL),
  CONSTRAINT sending_is_whole   CHECK ((sent_at IS NULL) = (sent_by IS NULL) AND (sent_at IS NULL) = (expected_on IS NULL)),
  CONSTRAINT sent_before        CHECK ((status IN ('sent', 'received') AND sent_at IS NOT NULL) OR (status IN ('awaiting_approval', 'approved') AND sent_at IS NULL) OR status = 'cancelled'),
  CONSTRAINT received_is_whole  CHECK ((status = 'received') = (received_at IS NOT NULL)),
  CONSTRAINT cancelled_is_whole CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)
                                   AND (cancelled_at IS NULL) = (cancelled_by IS NULL)
                                   AND (cancelled_at IS NULL) = (cancel_reason IS NULL))
);
CREATE INDEX purchase_orders_newest ON purchase_orders (org_id, raised_on DESC, order_no DESC);
CREATE INDEX purchase_orders_open ON purchase_orders (org_id, supplier_id) WHERE status IN ('awaiting_approval', 'approved', 'sent');

COMMENT ON TABLE purchase_orders IS 'What the company has asked its suppliers for, and how far each order has got.';
COMMENT ON COLUMN purchase_orders.approval IS 'within_limit: small enough to need nobody. manager: approved_by says who.';
COMMENT ON COLUMN purchase_orders.expected_on IS 'When the delivery is due. Late is worked out from it, never stored.';

CREATE TABLE purchase_order_lines (
  org_id     tenant_id     NOT NULL,
  order_id   bigint        NOT NULL,
  line_no    smallint      NOT NULL CHECK (line_no BETWEEN 1 AND 50),
  product_id bigint        NOT NULL,
  quantity   integer       NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  -- Copied from supplier_products on purpose: prices change, and an old order
  -- must keep the price it was placed at.
  unit_cost  numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  UNIQUE (org_id, order_id, product_id),
  UNIQUE (org_id, order_id, line_no, product_id), -- lets a delivery prove it is for this line's product
  FOREIGN KEY (org_id, order_id) REFERENCES purchase_orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);
CREATE INDEX purchase_order_lines_by_product ON purchase_order_lines (org_id, product_id);

COMMENT ON TABLE purchase_order_lines IS 'The products on an order. How many have arrived is the sum of their stock_movements.';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_orders', 'purchase_order_lines']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL TO stockroom_app '
      'USING (org_id = current_setting(''app.tenant_id'', true)) '
      'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON purchase_orders, purchase_order_lines TO stockroom_app;
-- An order's progress, column by column. Not its number, supplier, notes or who
-- raised it; and nothing at all on its lines.
GRANT UPDATE (status, approval, approved_by, approved_at, sent_by, sent_at, expected_on, received_at,
              cancelled_by, cancelled_at, cancel_reason)
  ON purchase_orders TO stockroom_app;
