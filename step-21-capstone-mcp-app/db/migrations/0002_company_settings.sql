-- 0002: COMPANY SETTINGS: each company's own rules
--
-- One row per company. A company with no row uses the defaults in
-- src/tenant/settings.ts.
--
-- It is also the pattern for every table with an org_id:
--   ENABLE  turns row-level security on.
--   FORCE   applies it to the table's owner too.
--   policy  the connector sees (USING) and writes (WITH CHECK) only the rows of
--           the company set for this transaction. src/db/tenant.ts sets it, from
--           the verified token. With no company set, current_setting returns
--           NULL, which equals no org_id: no rows, and nothing can be written.

CREATE TABLE company_settings (
  org_id         tenant_id     PRIMARY KEY,
  currency       text          NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  time_zone      text          NOT NULL CHECK (time_zone ~ '^[A-Za-z0-9_+/-]{1,64}$'),
  approval_limit numeric(12,2) NOT NULL CHECK (approval_limit >= 0),
  updated_at     timestamptz   NOT NULL DEFAULT now()
);

COMMENT ON TABLE company_settings IS 'Each company''s own rules, changed by its managers.';
COMMENT ON COLUMN company_settings.currency IS 'ISO 4217 code, such as PKR.';
COMMENT ON COLUMN company_settings.time_zone IS 'IANA name, such as Asia/Karachi: it decides which day a delivery is late.';
COMMENT ON COLUMN company_settings.approval_limit IS 'Purchase orders up to this total need no manager. 0: every order waits.';

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
