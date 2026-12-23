// The events queue's consumer: delivers each event to the webhooks of the
// company's members who subscribed to it.
//
//   learn-mcp-step-17-events      handleEventBatch: deliver, then mark published
//   learn-mcp-step-17-events-dlq  handleEventDeadLetters: give up, mark published
//
// For one message:
//   1. Read the event from the outbox, as the envelope's company (forTenant,
//      so row-level security applies). An event ID from another company, or
//      one that doesn't exist, finds nothing and is dropped.
//   2. List the company's CURRENT members and their roles from D1, right
//      now ("Authority at run time", AGENTS.md). Only they are asked for
//      subscriptions, so someone removed from the company gets nothing. Step
//      16: only an admin may subscribe a webhook (SECURITY.md R3), so a
//      member who is no longer an admin has their subscriptions deleted,
//      secrets included, before anything is sent, and is skipped.
//   3. Ask each member's UserState for their verified webhooks to this event,
//      skip the ones already sent this event, POST the rest (src/events/webhook.ts
//      checks each URL again first), and record each success.
//   4. If nothing needs another try, mark the event published.
//
// Delivery is AT LEAST ONCE: a message can come twice, a POST can succeed
// just before a crash. UserState's delivery log stops the first case; the
// receiver drops the second by the webhook-id header, which is the eventId
// and the same on every try, as the Events extension asks of receivers.
//
// Subscriptions live in each user's UserState (the README's design). The
// cost: a company-wide event asks every member's object, one call each. A
// Stockroom company has a handful of members, so that's a handful of calls.
// NOTES.md has the trade-off against one object per company.

import { DatabaseError } from "../db/client";
import { forTenant } from "../db/tenant";
import { userState } from "../state/user-state-client";
import { loadCompanyDatabase } from "../tenant/context";
import { TENANT_ID } from "../tenant/names";
import { type EventMessage, eventMessageSchema, FIND_EVENT_SQL, MARK_PUBLISHED_SQL, type OutboxRow, toOccurrence } from "./outbox";
import { postWebhook } from "./webhook";
import { type SpanAttributes, withSpan } from "../observability/spans";
import { errorForLog } from "../security/log";

export const EVENT_QUEUE = "learn-mcp-step-17-events";
export const EVENT_DEAD_LETTER_QUEUE = "learn-mcp-step-17-events-dlq";
// Waits between tries when a webhook failed: 30 s, 60 s, 120 s, 240 s. With
// maxRetries 4 (cloudflare.config.ts) that's 5 tries over about 7.5 minutes,
// inside the 10 to 15 minutes the Events extension suggests.
const RETRY_BASE_SECONDS = 30;

const MEMBERS_SQL = `SELECT "userId" AS user_id, role FROM member WHERE "organizationId" = ?`;

export interface DeliveryReport {
  outcome: "delivered" | "not_found";
  sent: number; // POSTs that succeeded now
  skipped: number; // already sent on an earlier try
  failed: number; // failed for good (410, 413, a URL that no longer passes)
  retry: boolean; // at least one failure worth another try
}

export async function handleEventBatch(batch: MessageBatch<unknown>, env: Env, fetchImpl?: typeof fetch): Promise<void> {
  for (const msg of batch.messages) {
    const parsed = eventMessageSchema.safeParse(msg.body);
    if (!parsed.success) {
      console.error({ event: "events.bad_message", id: msg.id, issues: parsed.error.issues.length });
      msg.ack();
      continue;
    }
    try {
      const report = await withSpan("queue.process", aboutMessage("events", msg, parsed.data), () => deliverEvent(parsed.data, env.AUTH_DB, fetchImpl));
      if (report.retry) msg.retry({ delaySeconds: RETRY_BASE_SECONDS * 2 ** (msg.attempts - 1) });
      else msg.ack();
    } catch (error) {
      console.warn({
        event: "events.retry",
        eventId: parsed.data.eventId,
        attempt: msg.attempts,
        code: error instanceof DatabaseError ? error.code : "not_database",
      });
      msg.retry({ delaySeconds: RETRY_BASE_SECONDS * 2 ** (msg.attempts - 1) });
    }
  }
}

// Step 17: which message a span is about (see src/imports/consumer.ts).
function aboutMessage(queue: string, msg: Message<unknown>, { eventId, tenant }: EventMessage): SpanAttributes {
  return {
    "messaging.destination.name": queue,
    "messaging.message.id": msg.id,
    "stockroom.attempt": msg.attempts,
    "stockroom.request_id": tenant.requestId,
    "stockroom.org_id": tenant.orgId,
    "stockroom.event_id": eventId,
  };
}

// One event, to every subscribed webhook in its company. Throws only when the
// database or D1 didn't answer: the whole message is then tried again, and
// the deliveries already made are skipped.
export async function deliverEvent(message: EventMessage, authDb: D1Database, fetchImpl?: typeof fetch): Promise<DeliveryReport> {
  const { orgId, requestId } = message.tenant;
  const log = { eventId: message.eventId, requestId };
  const company = { orgId, database: await loadCompanyDatabase(authDb, orgId) };
  const row = await forTenant(company, async (db) => (await db.query<OutboxRow>(FIND_EVENT_SQL, [orgId, message.eventId])).rows[0]);
  if (!row) {
    // Not this company's event (a forged or broken message): nothing is sent.
    console.error({ event: "events.not_found", ...log, orgId });
    return { outcome: "not_found", sent: 0, skipped: 0, failed: 0, retry: false };
  }

  // What every subscriber receives: the event, plus its position in the
  // company's outbox as a cursor the client may keep (a "safe-to-persist
  // watermark", in the extension's words).
  const body = JSON.stringify({ ...toOccurrence(row), cursor: row.seq });
  const report: DeliveryReport = { outcome: "delivered", sent: 0, skipped: 0, failed: 0, retry: false };

  const members = await authDb.prepare(MEMBERS_SQL).bind(orgId).all<{ user_id: string; role: string }>();
  for (const { user_id: userId, role } of members.results) {
    if (!TENANT_ID.test(userId)) continue; // can't name an object; never a real Better Auth ID
    const state = userState({ orgId, userId });
    if (role !== "admin") {
      // Demoted since they subscribed: stop, and keep nothing of theirs.
      const dropped = await state.removeAllWebhooks();
      if (dropped > 0) console.log({ event: "events.subscriptions_dropped", ...log, userId, dropped, reason: "not an admin" });
      continue;
    }
    for (const hook of await state.webhooksFor(row.name)) {
      if (await state.wasDelivered(hook.id, row.event_id)) {
        report.skipped++;
        continue;
      }
      const result = await postWebhook(
        { url: hook.url, secret: hook.secret, webhookId: row.event_id, subscriptionId: hook.id, body },
        fetchImpl,
      );
      if (result.ok) {
        await state.markDelivered(hook.id, row.event_id);
        report.sent++;
      } else if (result.retry) {
        report.retry = true;
        console.warn({ event: "events.webhook_failed", ...log, subscriptionId: hook.id, status: result.status, reason: result.reason });
      } else {
        report.failed++;
        // 410 Gone: the receiver says this subscription is over. The
        // extension treats it as final, so stop sending to it at all.
        if (result.status === 410) await state.removeWebhook(hook.id);
        console.warn({ event: "events.webhook_refused", ...log, subscriptionId: hook.id, status: result.status, reason: result.reason });
      }
    }
  }

  if (!report.retry) await forTenant(company, (db) => db.query(MARK_PUBLISHED_SQL, [orgId, row.event_id]), { write: true });
  console.log({ event: "events.delivered", ...log, name: row.name, sent: report.sent, skipped: report.skipped, failed: report.failed, retry: report.retry });
  return report;
}

// The dead-letter queue: an event whose webhooks still failed after every
// try. Nothing more will be tried, so mark it published, or the relay would
// send it round again forever. It stays in the outbox, so events/poll and
// list_recent_events still show it.
// Step 16: it acts for no person, so it runs under its own service identity,
// named in every log line, with the least it needs: it marks one event
// published, as that event's company, through forTenant. It sends nothing.
export const EVENT_DEAD_LETTER_IDENTITY = "service:events-dead-letters";

export async function handleEventDeadLetters(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const msg of batch.messages) {
    const parsed = eventMessageSchema.safeParse(msg.body);
    if (!parsed.success) {
      msg.ack();
      continue;
    }
    const { orgId } = parsed.data.tenant;
    try {
      await withSpan("queue.process", aboutMessage("events-dlq", msg, parsed.data), async () => {
        const company = { orgId, database: await loadCompanyDatabase(env.AUTH_DB, orgId) };
        await forTenant(company, (db) => db.query(MARK_PUBLISHED_SQL, [orgId, parsed.data.eventId]), { write: true });
      });
      console.warn({ event: "events.gave_up", actor: EVENT_DEAD_LETTER_IDENTITY, eventId: parsed.data.eventId, requestId: parsed.data.tenant.requestId });
      msg.ack();
    } catch (error) {
      // Step 17: this used to retry without a word.
      console.warn({ event: "events.dead_letter_retry", actor: EVENT_DEAD_LETTER_IDENTITY, eventId: parsed.data.eventId, attempt: msg.attempts, ...errorForLog(error) });
      msg.retry({ delaySeconds: RETRY_BASE_SECONDS });
    }
  }
}
