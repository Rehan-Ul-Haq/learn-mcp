-- 0008: ORDER REMINDERS: which emails an order has already caused
--
-- One row for each reminder that came due, whether its emails went out or not,
-- so the order can show it even if nobody got the email. The order's Workflow
-- run (src/reminders/workflow.ts) writes it after sending.
--
-- counted_from is the day the wait is counted from: the day the order was raised,
-- approved, or due. If a supplier moves the delivery, the count starts again from
-- the new day, and so do the reminders.

CREATE TABLE order_reminders (
  org_id       tenant_id   NOT NULL,
  order_id     bigint      NOT NULL,
  kind         text        NOT NULL CHECK (kind IN ('waiting', 'unsent', 'late')),
  counted_from date        NOT NULL,
  days         smallint    NOT NULL CHECK (days BETWEEN 1 AND 365),
  result       text        NOT NULL CHECK (result IN ('sent', 'partly', 'failed', 'nobody', 'over_limit')),
  sent         smallint    NOT NULL DEFAULT 0 CHECK (sent >= 0),
  failed       smallint    NOT NULL DEFAULT 0 CHECK (failed >= 0),
  reminded_at  timestamptz NOT NULL DEFAULT now(),
  -- A step that runs twice can't record the same reminder twice.
  PRIMARY KEY (org_id, order_id, kind, counted_from, days),
  FOREIGN KEY (org_id, order_id) REFERENCES purchase_orders (org_id, order_id)
);
CREATE INDEX order_reminders_by_time ON order_reminders (org_id, reminded_at);

COMMENT ON TABLE order_reminders IS 'Reminders about orders that wait too long. No addresses and no names.';
COMMENT ON COLUMN order_reminders.result IS 'sent, partly (some managers), failed, nobody (no manager to tell), over_limit (too many that day).';

ALTER TABLE order_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_reminders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_reminders FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON order_reminders TO stockroom_app;
