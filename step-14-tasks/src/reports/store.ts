// The fixed SQL for sales reports (the sales_reports table, migration 0014,
// and the year's orders it adds up). Every statement takes the company as $1
// and runs inside forTenant, so row-level security and the `org_id = $1`
// filter both keep it to one company (test/query-check.test.ts reads every
// statement here). The model never writes SQL; tools and the Workflow pass
// values as parameters only.

// ---- the report row -------------------------------------------------------

// start_sales_report records the report before it starts the Workflow, so the
// report's status exists before any step runs.
export const INSERT_REPORT_SQL = `
INSERT INTO sales_reports (org_id, report_id, started_by, request_id, year)
VALUES ($1, $2, $3, $4, $5)`;

// The report this user is building now, if any (at most one: the unique
// index sales_reports_one_running), and whether it started long enough ago
// ($3, an interval such as '15 minutes') that its run may have stopped.
export const RUNNING_REPORT_SQL = `
SELECT r.report_id, r.created_at < now() - $3::interval AS overdue
  FROM sales_reports AS r
 WHERE r.org_id = $1 AND r.started_by = $2 AND r.status = 'running'`;

// Shows progress while the report is built. Only while it is running, so a
// late retry can't write "reading orders" over a finished report.
export const SET_STEP_SQL = `
UPDATE sales_reports
   SET current_step = $3, updated_at = now()
 WHERE org_id = $1 AND report_id = $2 AND status = 'running'`;

// Saves the totals and moves the report on to wait for approval. Only from
// 'running': a step that runs again finds it already moved and changes nothing.
export const SAVE_REPORT_SQL = `
UPDATE sales_reports
   SET status = 'awaiting_approval', totals = $3::jsonb, order_count = $4, revenue = $5,
       current_step = 'waiting for an admin to approve it', updated_at = now()
 WHERE org_id = $1 AND report_id = $2 AND status = 'running'`;

// approve_report notes that the approval was sent, for get_report_status to
// show while the Workflow pauses before publishing.
export const NOTE_APPROVAL_SQL = `
UPDATE sales_reports
   SET current_step = 'approved; publishing after a short pause', updated_at = now()
 WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'`;

// Publishes the report. Only from 'awaiting_approval', so it happens once.
export const PUBLISH_SQL = `
UPDATE sales_reports
   SET status = 'published', approved_by = $3, published_at = now(), current_step = NULL, updated_at = now()
 WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'`;

// Ends a report that won't be published (refused, expired or failed), with
// the reason. $5 lists the statuses it may end from, so an ending never
// overwrites a published report or an earlier ending.
export const END_REPORT_SQL = `
UPDATE sales_reports
   SET status = $3, status_reason = $4, current_step = NULL, updated_at = now()
 WHERE org_id = $1 AND report_id = $2 AND status = ANY($5::text[])`;

// The report's status, as the Workflow sees it after a guarded change.
export const REPORT_STATE_SQL = `
SELECT r.status, r.status_reason
  FROM sales_reports AS r
 WHERE r.org_id = $1 AND r.report_id = $2`;

// One report for get_report_status and approve_report. With an ID ($2): that
// report, if the caller started it or is an admin ($4). Without one: the
// caller's own latest report. A report the caller may not see is simply not
// found, so an unknown ID, a colleague's report and another company's report
// all get the same answer.
export const VISIBLE_REPORT_SQL = `
SELECT r.report_id, r.year, r.status, r.status_reason, r.current_step,
       r.started_by = $3 AS started_by_me,
       r.approved_by = $3 AS approved_by_me,
       r.order_count, r.revenue::float8 AS revenue, r.totals,
       to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at,
       to_char(r.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at
  FROM sales_reports AS r
 WHERE r.org_id = $1
   AND (CASE WHEN $2::uuid IS NULL THEN r.started_by = $3
             ELSE r.report_id = $2::uuid AND (r.started_by = $3 OR $4::boolean) END)
 ORDER BY r.created_at DESC
 LIMIT 1`;

// ---- reading the year's orders, one page at a time ------------------------
//
// A page is the next PAGE_SIZE orders of the year after a cursor, in
// (order_date, order_no) order: keyset paging, like list_orders
// (src/sales/orders.ts). The same cursor always gives the same page, which
// is what lets a page step run again safely.
//
// Parameters for every page statement:
//   $1  the company          $2  the year
//   $3  cursor's order_date, or null for the first page
//   $4  cursor's order_no, or null
// PAGE_END_SQL adds $5, the page size. The three totals statements add $5 and
// $6, the page's last order_date and order_no, and count every order in
// (cursor, last]: exactly the orders PAGE_END_SQL found.
//
// The adding up happens here, in SQL: on the Workers Free plan a Workflow
// step gets only 10 ms of CPU, which waiting for Postgres doesn't use, but
// adding up thousands of rows in JavaScript would. Revenue comes back in
// paisa (cents), as text, so pages add up exactly, with no rounding drift.

export const PAGE_END_SQL = `
SELECT to_char(k.order_date, 'YYYY-MM-DD') AS last_date, k.order_no AS last_no, k.n::int AS orders
  FROM (SELECT o.order_date, o.order_no, row_number() OVER (ORDER BY o.order_date, o.order_no) AS n
          FROM orders AS o
         WHERE o.org_id = $1
           AND o.order_date >= make_date($2::int, 1, 1) AND o.order_date < make_date($2::int + 1, 1, 1)
           AND ($3::date IS NULL OR (o.order_date, o.order_no) > ($3::date, $4::text))
         ORDER BY o.order_date, o.order_no
         LIMIT $5) AS k
 ORDER BY k.n DESC
 LIMIT 1`;

export const PAGE_BY_MONTH_SQL = `
SELECT to_char(o.order_date, 'YYYY-MM') AS key,
       count(DISTINCT o.order_id)::int AS orders,
       sum(i.quantity)::int AS units,
       round(sum(i.quantity * i.unit_price) * 100)::bigint::text AS cents
  FROM orders AS o
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
 WHERE o.org_id = $1
   AND o.order_date >= make_date($2::int, 1, 1) AND o.order_date < make_date($2::int + 1, 1, 1)
   AND ($3::date IS NULL OR (o.order_date, o.order_no) > ($3::date, $4::text))
   AND (o.order_date, o.order_no) <= ($5::date, $6::text)
 GROUP BY 1`;

export const PAGE_BY_PRODUCT_SQL = `
SELECT p.product_id::text AS key, p.name,
       count(DISTINCT o.order_id)::int AS orders,
       sum(i.quantity)::int AS units,
       round(sum(i.quantity * i.unit_price) * 100)::bigint::text AS cents
  FROM orders AS o
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
 WHERE o.org_id = $1
   AND o.order_date >= make_date($2::int, 1, 1) AND o.order_date < make_date($2::int + 1, 1, 1)
   AND ($3::date IS NULL OR (o.order_date, o.order_no) > ($3::date, $4::text))
   AND (o.order_date, o.order_no) <= ($5::date, $6::text)
 GROUP BY p.product_id, p.name`;

export const PAGE_BY_CUSTOMER_SQL = `
SELECT c.customer_id::text AS key, c.name,
       count(DISTINCT o.order_id)::int AS orders,
       sum(i.quantity)::int AS units,
       round(sum(i.quantity * i.unit_price) * 100)::bigint::text AS cents
  FROM orders AS o
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
 WHERE o.org_id = $1
   AND o.order_date >= make_date($2::int, 1, 1) AND o.order_date < make_date($2::int + 1, 1, 1)
   AND ($3::date IS NULL OR (o.order_date, o.order_no) > ($3::date, $4::text))
   AND (o.order_date, o.order_no) <= ($5::date, $6::text)
 GROUP BY c.customer_id, c.name`;
