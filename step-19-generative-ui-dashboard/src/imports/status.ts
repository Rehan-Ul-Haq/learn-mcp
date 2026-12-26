// One of the caller's own bulk imports, as get_import_status and the dashboard
// (step 19) both show it. Read inside the caller's forTenant() transaction. The
// company comes from the token (org_id = $1) and so does the user (started_by =
// $2): a colleague's import, another company's and an ID nobody used are all
// simply not found.

import type { DbClient } from "../db/client";
import type { TenantContext } from "../tenant/context";
import { FAILURE_COUNTS_SQL, FIRST_FAILURES_SQL, IMPORT_STATUS_SQL, type ImportProblem, PROBLEM_LABELS } from "./store";

export interface ImportStatus {
  id: string;
  status: "queued" | "refused" | "queue_failed";
  reason: string | null;
  startedAt: string;
  finished: boolean;
  total: number;
  done: number;
  failed: number;
  pending: number;
  ordersCreated: number;
  failures: { row: number; order_ref: string; reason: string }[];
  summary: { problem: ImportProblem; label: string; rows: number }[];
}

// `importId` null: the latest one. `failuresShown`: how many failed rows to
// return with their full reasons (0 for none; the counts are always there).
export async function readImport(db: DbClient, ctx: Pick<TenantContext, "orgId" | "userId">, importId: string | null, failuresShown: number): Promise<ImportStatus | null> {
  const { rows } = await db.query<{
    import_id: string;
    status: ImportStatus["status"];
    status_reason: string | null;
    total_rows: number;
    created_at: string;
    rows_done: number;
    rows_failed: number;
    orders_created: number;
  }>(IMPORT_STATUS_SQL, [ctx.orgId, ctx.userId, importId]);
  const row = rows[0];
  if (!row) return null;
  const failures =
    failuresShown === 0
      ? []
      : (await db.query<{ row_no: number; order_ref: string; reason: string }>(FIRST_FAILURES_SQL, [ctx.orgId, row.import_id, failuresShown])).rows;
  const counts = (await db.query<{ problem: ImportProblem; rows: number }>(FAILURE_COUNTS_SQL, [ctx.orgId, row.import_id])).rows;
  const pending = Math.max(0, row.total_rows - row.rows_done - row.rows_failed);
  return {
    id: row.import_id,
    status: row.status,
    reason: row.status_reason,
    startedAt: row.created_at,
    finished: row.status === "queue_failed" || pending === 0,
    total: row.total_rows,
    done: row.rows_done,
    failed: row.rows_failed,
    pending: row.status === "queue_failed" ? 0 : pending,
    ordersCreated: row.orders_created,
    failures: failures.map((f) => ({ row: f.row_no, order_ref: f.order_ref, reason: f.reason })),
    summary: counts.map((c) => ({ problem: c.problem, label: PROBLEM_LABELS[c.problem], rows: c.rows })),
  };
}
