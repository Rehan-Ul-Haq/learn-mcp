-- 0008: COMPANY SETTINGS: each company's own rules
--
-- One row per company. A company with no row uses the defaults in
-- src/tenant/settings.ts. The same row-level security as every other company
-- table (0007): the connector sees and writes only the current company's row.

CREATE TABLE company_settings (
  org_id                  tenant_id     PRIMARY KEY,
  currency                text          NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month smallint      NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(12,2) NOT NULL CHECK (sales_threshold >= 0),
  updated_at              timestamptz   NOT NULL DEFAULT now()
);

COMMENT ON TABLE company_settings IS 'Each company''s own rules, changed by its admins.';
COMMENT ON COLUMN company_settings.currency IS 'ISO 4217 code, such as PKR.';
COMMENT ON COLUMN company_settings.sales_threshold IS 'An order total from this amount up counts as a large order. 0 means no threshold.';

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
