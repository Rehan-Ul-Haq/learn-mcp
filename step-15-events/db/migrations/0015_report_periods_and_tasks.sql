-- 0015: REPORT PERIODS AND TASKS: a report covers a range of months, and can
-- wait for its starter to confirm a large one
--
-- Step 14 exposes the sales report Workflow as an MCP task
-- (generate_sales_report). Two things change in sales_reports:
--
--   1. A report covers a PERIOD, from one month to another (at most 24
--      months), not only one calendar year. period_from is the first day of
--      the first month; period_to is the first day of the month AFTER the
--      last, so a report counts orders with period_from <= order_date <
--      period_to. start_sales_report still asks for a year, which becomes
--      January to December of that year; `year` is now set only for those.
--   2. Two new statuses:
--        awaiting_confirmation  the report covers more than 12 months and
--                               waits for the user who started it to confirm
--                               its size (the task's input_required status);
--                               confirm_orders holds the size they are asked
--                               about.
--        cancelled              stopped by its starter (tasks/cancel, or they
--                               declined the size), or because nobody
--                               confirmed it, or because the starter left the
--                               company while it waited. Always with a reason.
--
-- A new migration, not an edit to 0014: 0014 has already run on every branch
-- (scripts/migrations.ts refuses an edited migration, by its checksum). The
-- constraint names below are the ones Postgres gave 0014's unnamed CHECKs,
-- the same on every database 0014 ran on.

ALTER TABLE sales_reports
  ADD COLUMN period_from    date,
  ADD COLUMN period_to      date,
  ADD COLUMN confirm_orders int CHECK (confirm_orders >= 0);

-- Every report so far was a calendar year.
UPDATE sales_reports
   SET period_from = make_date(year, 1, 1), period_to = make_date(year + 1, 1, 1);

ALTER TABLE sales_reports
  ALTER COLUMN period_from SET NOT NULL,
  ALTER COLUMN period_to SET NOT NULL,
  ALTER COLUMN year DROP NOT NULL;

-- Whole months, in order, 1 to 24 of them, from 2000 on.
ALTER TABLE sales_reports
  ADD CONSTRAINT sales_reports_period CHECK (
    extract(day FROM period_from) = 1 AND extract(day FROM period_to) = 1
    AND period_from >= date '2000-01-01'
    AND period_to > period_from
    AND period_to <= period_from + interval '24 months'
  );

-- The statuses, with the two new ones.
ALTER TABLE sales_reports DROP CONSTRAINT sales_reports_status_check;
ALTER TABLE sales_reports
  ADD CONSTRAINT sales_reports_status_check CHECK (status IN (
    'running', 'awaiting_confirmation', 'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'
  ));

-- A report that ended without being published always says why: cancelled too.
ALTER TABLE sales_reports DROP CONSTRAINT sales_reports_check;
ALTER TABLE sales_reports
  ADD CONSTRAINT sales_reports_reason CHECK (
    (status IN ('refused', 'expired', 'failed', 'cancelled')) = (status_reason IS NOT NULL)
  );

-- A report waiting for confirmation knows the size it asks about.
ALTER TABLE sales_reports
  ADD CONSTRAINT sales_reports_confirm_size CHECK (status <> 'awaiting_confirmation' OR confirm_orders IS NOT NULL);

-- Still one report being built per user: waiting for confirmation counts as
-- being built, so a user can't pile up reports that each wait for an answer.
DROP INDEX sales_reports_one_running;
CREATE UNIQUE INDEX sales_reports_one_running ON sales_reports (org_id, started_by)
  WHERE status IN ('running', 'awaiting_confirmation');

COMMENT ON TABLE sales_reports IS 'One sales report for a period of 1 to 24 months (start_sales_report or generate_sales_report), built by the SalesReportWorkflow: who started it, its status, its totals and who approved it. Its report_id is also its MCP task ID and its Workflow run ID.';
COMMENT ON COLUMN sales_reports.year IS 'The calendar year, for a report started with start_sales_report; NULL for one started with generate_sales_report.';
COMMENT ON COLUMN sales_reports.period_from IS 'The first day of the first month the report covers.';
COMMENT ON COLUMN sales_reports.period_to IS 'The first day of the month after the last month the report covers (exclusive).';
COMMENT ON COLUMN sales_reports.confirm_orders IS 'How many orders the period had when its starter was asked to confirm a report longer than 12 months.';
COMMENT ON COLUMN sales_reports.status IS 'running: being built; awaiting_confirmation: longer than 12 months, waiting for its starter to confirm; awaiting_approval: built, waiting for an admin; published: approved and published; refused: someone lost the right to it; expired: nobody approved it in 7 days; failed: the build stopped after its retries; cancelled: stopped by its starter, unconfirmed, or its starter left while it waited.';
