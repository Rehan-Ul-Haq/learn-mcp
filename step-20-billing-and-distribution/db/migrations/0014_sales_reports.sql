-- 0014: SALES REPORTS: year-end reports built by a Cloudflare Workflow
--
-- start_sales_report records one sales_reports row (status 'running'), then
-- starts a SalesReportWorkflow instance whose ID is the report's ID. The
-- Workflow reads the year's orders in pages, adds them up, saves the totals
-- here ('awaiting_approval'), waits for an admin's approval (approve_report),
-- pauses for a minute, re-checks everyone's rights and publishes the report
-- ('published'), or records why it didn't ('refused', 'expired', 'failed').
--
-- This row, not the Workflow, is the source of truth: Cloudflare keeps a
-- finished instance for only 3 days on the Workers Free plan, but a report
-- must outlive that. get_report_status reads it first and asks the Workflow
-- for live progress only while the report is still being built or approved.
--
-- Every change the Workflow makes is guarded by the status it expects
-- (UPDATE ... WHERE status = 'running'), so a step that runs twice changes
-- nothing the second time: that is what makes each step safe to retry.
--
-- The same row-level security as every other company table (0007, 0012).

CREATE TABLE sales_reports (
  org_id        tenant_id     NOT NULL,
  report_id     uuid          NOT NULL,
  started_by    text          NOT NULL CHECK (length(started_by) BETWEEN 1 AND 64),
  request_id    text          NOT NULL CHECK (length(request_id) BETWEEN 1 AND 128),
  year          int           NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  status        text          NOT NULL DEFAULT 'running'
                              CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  status_reason text          CHECK (length(status_reason) <= 300),
  current_step  text          CHECK (length(current_step) <= 100),
  order_count   int           CHECK (order_count >= 0),
  revenue       numeric(14,2) CHECK (revenue >= 0),
  totals        jsonb,
  approved_by   text          CHECK (length(approved_by) BETWEEN 1 AND 64),
  published_at  timestamptz,
  created_at    timestamptz   NOT NULL DEFAULT now(),
  updated_at    timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id),
  -- A report that ended without being published always says why.
  CHECK ((status IN ('refused', 'expired', 'failed')) = (status_reason IS NOT NULL)),
  -- Totals exist from the moment the report waits for approval.
  CHECK (status NOT IN ('awaiting_approval', 'published') OR (totals IS NOT NULL AND order_count IS NOT NULL AND revenue IS NOT NULL)),
  -- Published means approved, by someone, at a time.
  CHECK ((status = 'published') = (published_at IS NOT NULL AND approved_by IS NOT NULL))
);

-- get_report_status without an ID: the caller's latest report.
CREATE INDEX sales_reports_latest ON sales_reports (org_id, started_by, created_at DESC);

-- At most one report being built per user at a time. start_sales_report also
-- checks this first, to give a friendly answer; the index makes it hold even
-- when two calls race.
CREATE UNIQUE INDEX sales_reports_one_running ON sales_reports (org_id, started_by) WHERE status = 'running';

COMMENT ON TABLE sales_reports IS 'One year-end sales report (start_sales_report), built by the SalesReportWorkflow: who started it, its status, its totals and who approved it.';
COMMENT ON COLUMN sales_reports.report_id IS 'Also the ID of the Workflow instance that builds the report.';
COMMENT ON COLUMN sales_reports.status IS 'running: being built; awaiting_approval: built, waiting for an admin; published: approved and published; refused: someone lost the right to it; expired: nobody approved it in 7 days; failed: the build stopped after its retries.';
COMMENT ON COLUMN sales_reports.totals IS 'The report: totals by month, and the top products and customers by revenue (src/reports/totals.ts).';

ALTER TABLE sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_reports FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Least privilege: the tool adds a report, the Workflow and approve_report
-- only change its status and totals. Nothing is deleted through the connector.
GRANT SELECT, INSERT, UPDATE ON sales_reports TO stockroom_app;
