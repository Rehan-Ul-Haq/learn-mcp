-- 0011: COMPANY PLAYBOOK: each company's sales plan, for its skill
--
-- One row per company: the monthly revenue target, the product terms and the
-- sign-off steps its admins set with update_company_playbook. The server
-- renders this row into the company's own company-playbook skill
-- (src/skills/playbook.ts), quoted as data, never as instructions.
--
-- A table of its own rather than more columns on company_settings: these are
-- free text an admin types, while company_settings holds typed values that
-- the tools read on every call (and cache in KV).
--
-- The same row-level security as every other company table (0007, 0008): the
-- connector sees and writes only the current company's row. A company with no
-- row has no playbook yet, and its skill says so.

CREATE TABLE company_playbook (
  org_id         tenant_id     PRIMARY KEY,
  monthly_target numeric(14,2) NOT NULL CHECK (monthly_target >= 0),
  product_terms  text          NOT NULL CHECK (length(product_terms) <= 600),
  signoff_steps  text[]        NOT NULL CHECK (cardinality(signoff_steps) <= 5),
  updated_at     timestamptz   NOT NULL DEFAULT now(),
  updated_by     text          NOT NULL
);

COMMENT ON TABLE company_playbook IS 'Each company''s sales plan, set by its admins and served as its company-playbook skill.';
COMMENT ON COLUMN company_playbook.monthly_target IS 'The revenue the company aims for each month, in rupees. 0 means no target.';
COMMENT ON COLUMN company_playbook.product_terms IS 'Free text from an admin, up to 600 characters. Shown to the model as quoted data.';
COMMENT ON COLUMN company_playbook.signoff_steps IS 'Up to 5 steps, in order, for signing off a monthly review.';
COMMENT ON COLUMN company_playbook.updated_by IS 'The user ID of the admin who last saved it.';

ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_playbook FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_playbook TO stockroom_app;
