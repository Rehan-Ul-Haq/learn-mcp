// The reminders' queries. Each runs inside forTenant().

import type { DbClient } from "../db/client";
import { INSERT_AUDIT_SQL } from "../security/audit";
import { DEFAULT_SETTINGS } from "../tenant/settings";
import type { Kind } from "./schedule";

// Reminders one company can cause in a day. Far more than a small business needs;
// it stops somebody from raising hundreds of orders to flood an inbox.
export const DAILY_LIMIT = 50;

export interface WaitingOrder {
  id: string;
  kind: Kind | null;
  from: number;
  counted_from: string | null; // the same moment as a day, YYYY-MM-DD
  told: number[];
  raised: number;
  now: number;
  today: number; // reminders for the whole company in the last 24 hours
}

// A late delivery is counted from 9 in the morning of its day, in the company's
// own time zone, so nobody gets an email at midnight.
export async function waitingOrder(db: DbClient, orgId: string, orderNo: string): Promise<WaitingOrder | null> {
  const { rows } = await db.query<WaitingOrder>(
    `WITH place AS (
       SELECT coalesce((SELECT time_zone FROM company_settings WHERE org_id = $1), $3::text) AS zone
     ), waiting AS (
       SELECT o.org_id, o.order_id, o.raised_at,
              CASE o.status WHEN 'awaiting_approval' THEN 'waiting' WHEN 'approved' THEN 'unsent' WHEN 'sent' THEN 'late' END AS kind,
              CASE o.status WHEN 'awaiting_approval' THEN o.raised_at WHEN 'approved' THEN o.approved_at
                            WHEN 'sent' THEN (o.expected_on + time '09:00') AT TIME ZONE place.zone END AS since,
              CASE o.status WHEN 'awaiting_approval' THEN o.raised_on WHEN 'approved' THEN (o.approved_at AT TIME ZONE place.zone)::date
                            WHEN 'sent' THEN o.expected_on END AS counted_from
         FROM purchase_orders AS o CROSS JOIN place
        WHERE o.org_id = $1 AND o.order_no = $2
     )
     SELECT w.order_id::text AS id, w.kind, to_char(w.counted_from, 'YYYY-MM-DD') AS counted_from,
            coalesce(extract(epoch FROM w.since) * 1000, 0)::float8 AS from,
            extract(epoch FROM w.raised_at)::float8 * 1000 AS raised,
            extract(epoch FROM now())::float8 * 1000 AS now,
            ARRAY(SELECT r.days::int FROM order_reminders AS r
                   WHERE r.org_id = $1 AND r.order_id = w.order_id AND r.kind = w.kind AND r.counted_from = w.counted_from) AS told,
            (SELECT count(*)::int FROM order_reminders AS d WHERE d.org_id = $1 AND d.reminded_at > now() - interval '1 day') AS today
       FROM waiting AS w`,
    [orgId, orderNo, DEFAULT_SETTINGS.time_zone],
  );
  return rows[0] ?? null;
}

export const ACTOR = "service:reminders"; // nobody's rights: it only tells managers

export type Result = "sent" | "partly" | "failed" | "nobody" | "over_limit" | "email_off";
export interface Outcome {
  kind: Kind;
  counted_from: string;
  days: number;
  result: Result;
  sent: number;
  failed: number;
}

// Written once however often the step runs, and with it one line in the audit log.
export async function recordReminder(db: DbClient, orgId: string, orderId: string, o: Outcome): Promise<void> {
  const { rowCount } = await db.query(
    `INSERT INTO order_reminders (org_id, order_id, kind, counted_from, days, result, sent, failed)
     VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
    [orgId, orderId, o.kind, o.counted_from, o.days, o.result, o.sent, o.failed],
  );
  if (rowCount === 1) {
    await db.query(INSERT_AUDIT_SQL, [orgId, ACTOR, null, "order_reminder", o.result === "sent" || o.result === "email_off" ? "ok" : "error", null, null, Date.now()]);
  }
}
