-- 0004: USED CONFIRMATIONS: each one works once
--
-- Before anything destructive, the person types a value to confirm, and the
-- server gets back a sealed confirmation (src/security/confirm.ts). Its ID goes
-- here when it is used. The primary key is the rule: the second use of the same
-- ID can't be inserted, even at the same moment, so nothing happens twice.
--
-- A row matters only until its confirmation would have expired (5 minutes), so
-- the server deletes expired ones as it goes.

CREATE TABLE used_confirmations (
  org_id          tenant_id   NOT NULL,
  confirmation_id uuid        NOT NULL,
  used_by         text        NOT NULL CHECK (length(used_by) BETWEEN 1 AND 64),
  expires_at      timestamptz NOT NULL,
  PRIMARY KEY (org_id, confirmation_id)
);

COMMENT ON TABLE used_confirmations IS 'Confirmations already used, kept until they would have expired.';
COMMENT ON COLUMN used_confirmations.used_by IS 'The user ID from the verified token.';

ALTER TABLE used_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE used_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON used_confirmations FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, DELETE ON used_confirmations TO stockroom_app;
