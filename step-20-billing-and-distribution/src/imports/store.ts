// The fixed SQL for bulk imports (tables from db/migrations/0012). Every
// statement takes the company as $1 and runs inside forTenant, so row-level
// security and the `org_id = $1` filter both keep it to one company
// (test/query-check.test.ts reads every statement here).

import type { DbClient as Client } from "../db/client";
import type { ImportRow } from "./messages";

export const INSERT_IMPORT_SQL = `
INSERT INTO order_imports (org_id, import_id, started_by, request_id, total_rows, total_orders)
VALUES ($1, $2, $3, $4, $5, $6)`;

export const MARK_QUEUE_FAILED_SQL = `
UPDATE order_imports
   SET status = 'queue_failed', status_reason = $3
 WHERE org_id = $1 AND import_id = $2`;

// Once refused, an import stays refused: a later batch, or the same user
// re-added, doesn't restart it.
export const MARK_REFUSED_SQL = `
UPDATE order_imports
   SET status = 'refused', status_reason = $3
 WHERE org_id = $1 AND import_id = $2 AND status = 'queued'`;

export const FIND_IMPORT_SQL = `
SELECT started_by, status, status_reason
  FROM order_imports
 WHERE org_id = $1 AND import_id = $2`;

// The rows of one order that are already recorded: any at all means an
// earlier delivery of this message already handled the order.
export const RECORDED_ROWS_SQL = `
SELECT row_no
  FROM order_import_rows
 WHERE org_id = $1 AND import_id = $2 AND row_no = ANY($3::int[])`;

// Records rows in one statement. ON CONFLICT DO NOTHING only where a row may
// already be recorded on purpose (a refusal or the dead-letter queue, which
// never overwrite what a delivery saved). Recording a saved order has no ON
// CONFLICT: a clash there means a second delivery raced this one, so the
// whole transaction, order included, must roll back.
const insertRowsSql = (onConflict: string) => `
INSERT INTO order_import_rows (org_id, import_id, row_no, order_ref, status, order_no, reason, problem)
SELECT $1, $2, r.row_no, $3, $4, $5, $6, $8
  FROM unnest($7::int[]) AS r(row_no)${onConflict}`;
export const INSERT_ROWS_SQL = insertRowsSql("");
export const INSERT_ROWS_IF_NEW_SQL = insertRowsSql("\nON CONFLICT DO NOTHING");

// The caller's import (the latest one when $3 is NULL) with its counts. Only
// imports this user started: $2 is the verified user ID.
export const IMPORT_STATUS_SQL = `
SELECT i.import_id, i.status, i.status_reason, i.total_rows, i.total_orders,
       to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
       count(r.row_no) FILTER (WHERE r.status = 'done')::int AS rows_done,
       count(r.row_no) FILTER (WHERE r.status = 'failed')::int AS rows_failed,
       count(DISTINCT r.order_no)::int AS orders_created
  FROM order_imports AS i
  LEFT JOIN order_import_rows AS r ON r.org_id = i.org_id AND r.import_id = i.import_id
 WHERE i.org_id = $1 AND i.started_by = $2 AND ($3::uuid IS NULL OR i.import_id = $3::uuid)
 GROUP BY i.org_id, i.import_id
 ORDER BY i.created_at DESC
 LIMIT 1`;

export const FIRST_FAILURES_SQL = `
SELECT r.row_no, r.order_ref, r.reason
  FROM order_import_rows AS r
 WHERE r.org_id = $1 AND r.import_id = $2 AND r.status = 'failed'
 ORDER BY r.row_no
 LIMIT $3`;

// Failed rows counted by kind of problem (migration 0013), so hundreds of
// failures fit in a few lines.
export const FAILURE_COUNTS_SQL = `
SELECT r.problem, count(*)::int AS rows
  FROM order_import_rows AS r
 WHERE r.org_id = $1 AND r.import_id = $2 AND r.status = 'failed'
 GROUP BY r.problem
 ORDER BY rows DESC, r.problem`;

// The kinds of problem a failed row can have (the CHECK in migration 0013),
// each with the short label get_import_status shows.
export const PROBLEM_LABELS = {
  bad_date: "order_date isn't a date written as YYYY-MM-DD",
  future_date: "order_date is in the future",
  too_old: "order_date is before 2000",
  missing_field: "customer or product is empty",
  bad_quantity: "quantity isn't a whole number from 1 to 10000",
  mixed_order: "lines of one order have different dates or customers",
  repeated_product: "a product appears twice in one order",
  unknown_customer: "no customer with that email or name",
  ambiguous_customer: "more than one customer with that name",
  unknown_product: "no product with that name",
  ambiguous_product: "product name matches more than one product",
  refused: "stopped: the user's role or the company's plan no longer allows it",
  dead_letter: "the server couldn't process it after 4 tries",
} as const;
export type ImportProblem = keyof typeof PROBLEM_LABELS;

// Postgres CHECKs reasons at 300 characters; keep them shorter, whole words.
export function shortReason(text: string): string {
  return text.length <= 300 ? text : `${text.slice(0, 296).replace(/\s+\S*$/, "")} ...`;
}

export interface RowRecord {
  orgId: string;
  importId: string;
  orderRef: string;
  rows: Pick<ImportRow, "rowNo">[];
}

export async function recordRows(
  db: Client,
  { orgId, importId, orderRef, rows }: RowRecord,
  outcome: { status: "done"; orderNo: string } | { status: "failed"; problem: ImportProblem; reason: string },
  { ifNew = false } = {},
): Promise<void> {
  await db.query(ifNew ? INSERT_ROWS_IF_NEW_SQL : INSERT_ROWS_SQL, [
    orgId,
    importId,
    orderRef,
    outcome.status,
    outcome.status === "done" ? outcome.orderNo : null,
    outcome.status === "failed" ? shortReason(outcome.reason) : null,
    rows.map((row) => row.rowNo),
    outcome.status === "failed" ? outcome.problem : null,
  ]);
}
