// The event outbox (db/migrations/0016_event_outbox.sql): writing events in
// the transaction that caused them, then handing them to the events queue.
//
//   inside forTenant(..., { write: true }):
//     recordOrderEvents(db, envelope, order)    order.created + the monthly target check
//     recordTargetCheck(db, envelope, day)      the target check alone (imports)
//   after forTenant has committed:
//     publishEvents(recorded)                   to the queue; never throws
//
// Why two halves: a queue send is not part of the Postgres transaction. If we
// sent first, a rolled-back order would still be announced; if we sent inside
// the transaction and then COMMIT failed, the same. So the outbox row commits
// with the order, and only then is the event sent. If that send fails (the
// queue unreachable for a moment), the order is still saved and its event is
// still in the outbox: the relay (src/events/relay.ts) sends it later, and
// events/poll and list_recent_events read the outbox directly anyway.
//
// Every statement takes the company as $1 and runs inside forTenant, so
// row-level security applies on top (book lesson 19.9).

import { env } from "cloudflare:workers";
import type { DbClient as Client } from "../db/client";
import { z } from "zod";
import { TIME_ZONE, todayIn } from "../sales/place-order";
import { type TenantEnvelope, tenantEnvelopeSchema } from "../tenant/names";
import { errorForLog } from "../security/log";
import {
  EVENTS,
  type EventName,
  type EventPayloads,
  orderCreatedPayload,
  salesThresholdReachedPayload,
} from "./definitions";
import { NEXT_STEPS_META_KEY, type NextStep, nextSteps } from "./next-steps";
import { withSpan } from "../observability/spans";

// One event, recorded in this transaction, waiting to be published once it commits.
export interface RecordedEvent {
  envelope: TenantEnvelope;
  eventId: string;
  name: EventName;
}

// What goes on the events queue: the envelope and the event's ID, nothing
// else. The consumer reads the event itself from the outbox, under the
// envelope's company, so a message can't carry a payload the outbox doesn't
// hold, and an event of another company simply isn't found.
export const eventMessageSchema = z.strictObject({
  v: z.literal(1),
  tenant: tenantEnvelopeSchema,
  eventId: z.uuid(),
});
export type EventMessage = z.infer<typeof eventMessageSchema>;

// ---- writing ----------------------------------------------------------------

const INSERT_EVENT_SQL = `
INSERT INTO event_outbox (org_id, name, dedupe_key, data, actor_user_id, request_id)
VALUES ($1, $2, $3, $4::jsonb, $5, $6)
ON CONFLICT (org_id, name, dedupe_key) DO NOTHING
RETURNING event_id::text AS event_id`;

// Records one event. Returns null when this happening was already recorded
// (the same order number, or the same month and target): nothing new to send.
export async function recordEvent<N extends EventName>(
  db: Client,
  envelope: TenantEnvelope,
  name: N,
  data: EventPayloads[N],
): Promise<RecordedEvent | null> {
  const definition = EVENTS[name];
  // Checked once more right before storing: the outbox only ever holds
  // payloads that keep the contract events/list publishes.
  const payload = definition.payload.parse(data);
  const result = await db.query<{ event_id: string }>(INSERT_EVENT_SQL, [
    envelope.orgId,
    name,
    definition.dedupeKey(payload),
    JSON.stringify(payload),
    envelope.userId,
    envelope.requestId,
  ]);
  const row = result.rows[0];
  return row ? { envelope, eventId: row.event_id, name } : null;
}

// The company's currency (company_settings, default PKR as in src/tenant/settings.ts).
const CURRENCY_SQL = "SELECT currency FROM company_settings WHERE org_id = $1";

async function currencyOf(db: Client, orgId: string): Promise<string> {
  const row = (await db.query<{ currency: string }>(CURRENCY_SQL, [orgId])).rows[0];
  return row?.currency ?? "PKR";
}

// order.created, then the monthly target check, for an order just saved in
// this transaction. Used by placeOrder (create_order and submit_draft).
export async function recordOrderEvents(
  db: Client,
  envelope: TenantEnvelope,
  order: { order_no: string; order_date: string; customer: { name: string }; lines: unknown[]; total: number },
): Promise<RecordedEvent[]> {
  const currency = await currencyOf(db, envelope.orgId);
  const created = await recordEvent(db, envelope, "order.created", orderCreatedPayload({ ...order, currency }));
  const reached = await recordTargetCheck(db, envelope, order.order_date, currency);
  return [created, reached].filter((event): event is RecordedEvent => event !== null);
}

// ---- the monthly target ------------------------------------------------------

const TARGET_SQL = "SELECT monthly_target::float8 AS target FROM company_playbook WHERE org_id = $1";

// One lock per company, held to the end of this transaction. Two orders saved
// at the same moment would otherwise each add up the month without the
// other's (uncommitted) order, both stay under the target, and the crossing
// would go unannounced. With the lock, the second waits for the first to
// commit, then adds up a month that includes it. Only taken when the company
// has a target, so most orders never wait.
const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtextextended('event_outbox:target:' || $1, 0))";

// The month's sales: the same sum as get_sales_summary (quantity x the price
// saved on the line), for orders dated in the month.
const MONTH_TOTAL_SQL = `
SELECT coalesce(sum(oi.quantity * oi.unit_price), 0)::float8 AS total
  FROM orders AS o
  JOIN order_items AS oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
 WHERE o.org_id = $1
   AND o.order_date >= $2::date
   AND o.order_date < ($2::date + interval '1 month')`;

// Records sales.threshold_reached if an order dated `orderDay` has brought
// its month to the company's monthly target. Only the current month counts:
// an order dated last month, or an import of last year's history, can't
// announce a target "reached" long ago. Returns null when there is nothing
// to announce, or it was announced already for this month and target.
export async function recordTargetCheck(
  db: Client,
  envelope: TenantEnvelope,
  orderDay: string,
  knownCurrency?: string,
): Promise<RecordedEvent | null> {
  const month = orderDay.slice(0, 7);
  if (month !== todayIn(TIME_ZONE).slice(0, 7)) return null;

  const target = (await db.query<{ target: number }>(TARGET_SQL, [envelope.orgId])).rows[0]?.target ?? 0;
  if (!(target > 0)) return null; // no playbook, or a target of 0: no event

  await db.query(LOCK_SQL, [envelope.orgId]);
  const total = (await db.query<{ total: number }>(MONTH_TOTAL_SQL, [envelope.orgId, `${month}-01`])).rows[0]?.total ?? 0;
  if (total < target) return null;

  const currency = knownCurrency ?? (await currencyOf(db, envelope.orgId));
  return recordEvent(db, envelope, "sales.threshold_reached", salesThresholdReachedPayload({ month, total, threshold: target, currency }));
}

// ---- publishing ----------------------------------------------------------------

// Sends events, already committed, to the events queue. Never throws: the
// tool that saved the order has succeeded whatever happens here. A failed
// send is logged and left for the relay, which finds the row unpublished.
// sendBatch only waits for the queue to accept the messages, not for any
// client, so a slow webhook never delays the tool call.
export async function publishEvents(events: RecordedEvent[]): Promise<void> {
  if (events.length === 0) return;
  const messages = events.map(({ envelope, eventId }) => ({ body: { v: 1, tenant: envelope, eventId } satisfies EventMessage }));
  try {
    const about = { "messaging.destination.name": "events", "messaging.batch.message_count": messages.length, "stockroom.request_id": events[0].envelope.requestId };
    await withSpan("queue.send", about, () => env.EVENT_QUEUE.sendBatch(messages));
    console.log({ event: "events.queued", requestId: events[0].envelope.requestId, events: events.map((e) => e.name) });
  } catch (error) {
    console.error({
      event: "events.queue_failed",
      requestId: events[0].envelope.requestId,
      events: events.length,
      ...errorForLog(error),
    });
  }
}

// ---- reading -------------------------------------------------------------------

// What a client receives for one event (the Events extension's EventOccurrence).
// Step 15, prompt 5: _meta carries the tool calls that follow from the event
// (src/events/next-steps.ts), so the model can start a report or show a widget.
export interface EventOccurrence {
  eventId: string;
  name: EventName;
  timestamp: string; // ISO 8601
  data: Record<string, unknown>;
  _meta: { [NEXT_STEPS_META_KEY]: NextStep[] };
}

export interface OutboxRow {
  seq: string; // bigint, as text
  event_id: string;
  name: EventName;
  data: Record<string, unknown>;
  created_at: Date;
  published_at: Date | null;
  actor_user_id: string;
  request_id: string;
}

// seq is sent as text (a bigint doesn't fit a JavaScript number), under its own
// name. So sort by event_outbox.seq, never plain seq: plain seq in ORDER BY
// means the text column, where "999" comes after "1000", and a poll could then
// skip events for good (step 17 found it when the numbers passed 1000).
const COLUMNS = "seq::text AS seq, event_id::text AS event_id, name, data, created_at, published_at, actor_user_id, request_id";

export const FIND_EVENT_SQL = `SELECT ${COLUMNS} FROM event_outbox WHERE org_id = $1 AND event_id = $2::uuid`;

export const MARK_PUBLISHED_SQL = `
UPDATE event_outbox SET published_at = now()
 WHERE org_id = $1 AND event_id = $2::uuid AND published_at IS NULL`;

// The newest position in the company's outbox: where a cursor of null
// ("from now") starts.
export const LATEST_SEQ_SQL = "SELECT coalesce(max(seq), 0)::text AS seq FROM event_outbox WHERE org_id = $1";

// Events after a position, oldest first. Two guards:
//   - SETTLE: only rows at least 2 seconds old. seq is taken when a row is
//     inserted, not when it commits, so a slow transaction can commit seq 10
//     after seq 11 is already visible. A cursor that had moved past 11 would
//     then skip 10 forever. Waiting until rows are a little old lets such a
//     transaction finish first (ours take well under a second).
//   - max age: the caller's maxAgeMs, and never more than 30 days (the
//     relay deletes older rows anyway).
export const SETTLE_SECONDS = 2;
export const EVENTS_AFTER_SQL = `
SELECT ${COLUMNS}
  FROM event_outbox
 WHERE org_id = $1
   AND ($2::text IS NULL OR name = $2)
   AND seq > $3::bigint
   AND created_at <= now() - make_interval(secs => ${SETTLE_SECONDS})
   AND created_at >= now() - make_interval(secs => $4::float8 / 1000)
 ORDER BY event_outbox.seq
 LIMIT $5`;

// list_recent_events: the company's events, newest first, within `days`,
// older than a cursor when paging back. No settle wait: newest-first paging
// can't skip a late commit the way a forward cursor can.
export const RECENT_EVENTS_SQL = `
SELECT ${COLUMNS}
  FROM event_outbox
 WHERE org_id = $1
   AND ($2::text IS NULL OR name = $2)
   AND ($3::bigint IS NULL OR seq < $3::bigint)
   AND created_at >= now() - make_interval(days => $4::int)
 ORDER BY event_outbox.seq DESC
 LIMIT $5`;

export function toOccurrence(row: OutboxRow): EventOccurrence {
  return {
    eventId: row.event_id,
    name: row.name,
    timestamp: row.created_at.toISOString(),
    data: row.data,
    // Built from the payload as stored, which passed its schema before it was saved.
    _meta: { [NEXT_STEPS_META_KEY]: nextSteps(row.name, row.data as never) },
  };
}
