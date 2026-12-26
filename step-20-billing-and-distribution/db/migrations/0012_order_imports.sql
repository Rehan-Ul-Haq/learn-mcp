-- 0012: ORDER IMPORTS: bulk imports run in the background through a queue
--
-- bulk_import_orders records one order_imports row, then sends the CSV's
-- orders to the learn-mcp-step-12-order-imports queue in messages of up to
-- 50 rows. The Worker's queue consumer saves each order and records what
-- happened to every CSV row in order_import_rows. get_import_status reads
-- both tables.
--
-- order_import_rows is also what makes the consumer idempotent. Queues
-- deliver at least once, so the same message can arrive twice. An order and
-- the rows that record it are written in ONE transaction, and the primary key
-- (org_id, import_id, row_no) lets each CSV row be recorded only once: a
-- second delivery finds its rows already recorded and saves nothing.
--
-- The same row-level security as every other company table (0007, 0011).

CREATE TABLE order_imports (
  org_id        tenant_id   NOT NULL,
  import_id     uuid        NOT NULL,
  started_by    text        NOT NULL CHECK (length(started_by) BETWEEN 1 AND 64),
  request_id    text        NOT NULL CHECK (length(request_id) BETWEEN 1 AND 128),
  total_rows    int         NOT NULL CHECK (total_rows BETWEEN 1 AND 1000),
  total_orders  int         NOT NULL CHECK (total_orders BETWEEN 1 AND total_rows),
  status        text        NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'refused', 'queue_failed')),
  status_reason text        CHECK (length(status_reason) <= 300),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

-- get_import_status without an ID: the caller's latest import.
CREATE INDEX order_imports_latest ON order_imports (org_id, started_by, created_at DESC);

CREATE TABLE order_import_rows (
  org_id      tenant_id   NOT NULL,
  import_id   uuid        NOT NULL,
  row_no      int         NOT NULL CHECK (row_no >= 2),
  order_ref   text        NOT NULL CHECK (length(order_ref) BETWEEN 1 AND 64),
  status      text        NOT NULL CHECK (status IN ('done', 'failed')),
  order_no    text,
  reason      text        CHECK (length(reason) <= 300),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_no),
  -- A failed row always says why.
  CHECK ((status = 'failed') = (reason IS NOT NULL)),
  FOREIGN KEY (org_id, import_id) REFERENCES order_imports (org_id, import_id) ON DELETE CASCADE,
  -- Deleting an order keeps the record that it was imported, without the number.
  FOREIGN KEY (org_id, order_no) REFERENCES orders (org_id, order_no) ON DELETE SET NULL (order_no)
);

COMMENT ON TABLE order_imports IS 'One bulk order import (bulk_import_orders): who started it, how many rows and orders it queued, and whether it was stopped.';
COMMENT ON COLUMN order_imports.status IS 'queued: being processed or finished; refused: stopped because the user lost the right to import; queue_failed: the rows never reached the queue.';
COMMENT ON TABLE order_import_rows IS 'What happened to each CSV row of an import: done (with the order number) or failed (with the reason). Its primary key makes a redelivered queue message save nothing twice.';
COMMENT ON COLUMN order_import_rows.row_no IS 'The row number as a spreadsheet shows it: the header is row 1, so the first order line is row 2.';

ALTER TABLE order_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_imports FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE order_import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_import_rows FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Least privilege: the tool and the consumer add imports and rows, and only an
-- import's status ever changes. Nothing is deleted through the connector.
GRANT SELECT, INSERT, UPDATE ON order_imports TO stockroom_app;
GRANT SELECT, INSERT ON order_import_rows TO stockroom_app;
