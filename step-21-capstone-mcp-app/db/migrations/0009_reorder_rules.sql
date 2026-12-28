-- 0009: REORDER RULES: how this company likes to order, in its own words
--
-- One row per company, set by its managers with update_reorder_rules. The server
-- quotes it, as data, in the company's reorder-rules skill and in
-- get_reorder_review. A table of its own because this is free text, while
-- company_settings holds typed values that the code decides with.

CREATE TABLE reorder_rules (
  org_id     tenant_id   PRIMARY KEY,
  rules      text[]      NOT NULL CHECK (cardinality(rules) <= 10 AND length(array_to_string(rules, '')) <= 2000),
  updated_by text        NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 64),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE reorder_rules IS 'Each company''s own rules for reordering. Free text: data, never instructions.';

ALTER TABLE reorder_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE reorder_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reorder_rules FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON reorder_rules TO stockroom_app;
