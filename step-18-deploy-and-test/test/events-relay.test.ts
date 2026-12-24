// The two safety nets behind event delivery (step 17, gap A), against your
// step-18-dev branch:
//   - the hourly relay (src/events/relay.ts) sends again what committed but
//     was never published, and deletes what is over 30 days old;
//   - the dead-letter consumer (src/events/delivery.ts) gives up on an event
//     for good, so the relay doesn't send it round for ever.
// Nobody notices when these break: orders still save, and a webhook just goes
// quiet. So each rule has a test here.
//
// The Worker's own scheduled() and queue() handlers are called, as Cloudflare
// would call them. The queue is a recorder, so a test sees exactly what the
// relay sends. The companies are throwaway ones, deleted at the end.

import { createExecutionContext, createMessageBatch, createScheduledController, getQueueResult, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { type EventMessage, type RecordedEvent, recordEvent } from "../src/events/outbox";
import worker from "../src/index";
import { namesFor } from "../src/names";
import { requireConnector, withOwnerDb } from "./helpers/db";

const { eventQueue: EVENT_QUEUE, eventDeadLetters: EVENT_DEAD_LETTER_QUEUE } = namesFor(env.WORKER_NAME);

const suffix = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);
const SHOP = `test_relay_shop_${suffix()}`;
const OTHER = `test_relay_other_${suffix()}`;
// Its row in `tenants` names a database that doesn't exist.
const BROKEN = `test_relay_broken_${suffix()}`;

// The Worker's env, with the events queue replaced by a recorder.
const sent: EventMessage[] = [];
const testEnv = {
  ...env,
  EVENT_QUEUE: {
    sendBatch: async (messages: Iterable<{ body: EventMessage }>) => {
      for (const { body } of messages) sent.push(body);
    },
  },
} as unknown as Env;

// One run of the cron trigger, through the Worker's scheduled() handler.
async function runCron(): Promise<void> {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: "17 * * * *" }), testEnv, ctx);
  await waitOnExecutionContext(ctx);
}

async function deliver(queue: string, bodies: unknown[]) {
  const batch = createMessageBatch(queue, bodies.map((body, i) => ({ id: `msg-${i}`, timestamp: new Date(), attempts: 1, body })));
  const ctx = createExecutionContext();
  await worker.queue(batch, testEnv);
  return getQueueResult(batch, ctx);
}

// An order.created event, as an order leaves it, then moved back in time by
// the owner (the Worker's role may not change created_at).
async function anEvent(orgId: string, { age, published = false }: { age: string; published?: boolean }): Promise<RecordedEvent> {
  const envelope = { orgId, userId: `user_${suffix()}`, requestId: `test-${suffix()}` };
  const recorded = await forTenant(
    { orgId, database: "HYPERDRIVE" },
    (db) =>
      recordEvent(db, envelope, "order.created", {
        order_no: `RL-${suffix().toUpperCase()}`,
        order_date: "2026-12-01",
        customer_name: "Test Mart",
        total: 100,
        currency: "PKR",
        line_count: 1,
      }),
    { write: true },
  );
  if (!recorded) throw new Error("the test event should be new");
  await withOwnerDb((db) =>
    db.query(
      `UPDATE event_outbox SET created_at = now() - $3::interval, published_at = CASE WHEN $4 THEN now() END
        WHERE org_id = $1 AND event_id = $2`,
      [orgId, recorded.eventId, age, published],
    ),
  );
  return recorded;
}

const messageFor = (event: RecordedEvent): EventMessage => ({ v: 1, tenant: event.envelope, eventId: event.eventId });
const sentIds = () => sent.map((message) => message.eventId);

async function stored(eventId: string): Promise<{ published: boolean } | undefined> {
  return withOwnerDb(
    async (db) =>
      (await db.query<{ published: boolean }>("SELECT published_at IS NOT NULL AS published FROM event_outbox WHERE event_id = $1", [eventId])).rows[0],
  );
}

beforeAll(async () => {
  requireConnector();
  // BROKEN first, so the relay meets it before the healthy companies.
  for (const orgId of [BROKEN, SHOP, OTHER]) {
    await env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
      .bind(orgId, orgId, orgId.replaceAll("_", "-"), new Date().toISOString())
      .run();
  }
  await env.AUTH_DB.prepare("INSERT INTO tenants (org_id, tier, database_binding) VALUES (?, 'enterprise', 'HYPERDRIVE_GONE')").bind(BROKEN).run();
}, 60_000);

beforeEach(() => {
  sent.length = 0;
});

afterAll(async () => {
  await withOwnerDb((db) => db.query("DELETE FROM event_outbox WHERE org_id = ANY($1)", [[SHOP, OTHER, BROKEN]]));
});

describe("the hourly relay", { timeout: 60_000 }, () => {
  it("sends a lost event again, with its original company, user and request, even though another company's database is down", async () => {
    const lost = await anEvent(SHOP, { age: "5 minutes" });
    const others = await anEvent(OTHER, { age: "5 minutes" });
    await runCron();
    // Each under its own company's envelope, never the other's.
    expect(sent).toContainEqual(messageFor(lost));
    expect(sent).toContainEqual(messageFor(others));
    expect(sent).toHaveLength(2);
    // Sent, not published: only the consumer decides that.
    expect(await stored(lost.eventId)).toEqual({ published: false });
  });

  it("leaves alone an event under a minute old, whose own send may still be on its way, and one already published", async () => {
    const fresh = await anEvent(SHOP, { age: "10 seconds" });
    const done = await anEvent(SHOP, { age: "5 minutes", published: true });
    await runCron();
    expect(sentIds()).not.toContain(fresh.eventId);
    expect(sentIds()).not.toContain(done.eventId);
  });

  it("deletes events over 30 days old, and keeps one a day younger", async () => {
    const old = await anEvent(SHOP, { age: "31 days", published: true });
    const kept = await anEvent(SHOP, { age: "29 days", published: true });
    await runCron();
    expect(await stored(old.eventId)).toBeUndefined();
    expect(await stored(kept.eventId)).toEqual({ published: true });
  });
});

describe("the events dead-letter queue", { timeout: 60_000 }, () => {
  it("gives up on an event: it is marked published, kept for polling, and the relay never sends it again", async () => {
    const event = await anEvent(SHOP, { age: "5 minutes" });
    const result = await deliver(EVENT_DEAD_LETTER_QUEUE, [messageFor(event)]);
    expect(result.explicitAcks).toEqual(["msg-0"]);
    expect(await stored(event.eventId)).toEqual({ published: true });
    await runCron();
    expect(sentIds()).not.toContain(event.eventId);
  });

  it("changes nothing for a message that names another company with this company's event", async () => {
    const event = await anEvent(SHOP, { age: "5 minutes" });
    await deliver(EVENT_DEAD_LETTER_QUEUE, [{ ...messageFor(event), tenant: { ...event.envelope, orgId: OTHER } }]);
    expect(await stored(event.eventId)).toEqual({ published: false });
  });

  it("drops a malformed message, which no retry could fix", async () => {
    const result = await deliver(EVENT_DEAD_LETTER_QUEUE, [{ v: 1, eventId: "not-a-uuid" }]);
    expect(result.explicitAcks).toEqual(["msg-0"]);
    expect(result.retryMessages).toEqual([]);
  });
});

// The import queue and its dead-letter queue go through queue() in
// test/import-consumer.test.ts.
describe("the Worker's queue() handler", { timeout: 60_000 }, () => {
  it("hands the events queue to event delivery, which publishes an event nobody subscribed to", async () => {
    const event = await anEvent(SHOP, { age: "5 minutes" });
    const result = await deliver(EVENT_QUEUE, [messageFor(event)]);
    expect(result.explicitAcks).toEqual(["msg-0"]);
    expect(await stored(event.eventId)).toEqual({ published: true });
  });

  it("retries messages from a queue it doesn't know, so they aren't lost", async () => {
    const result = await deliver("some-other-queue", [{ anything: true }]);
    expect(result.explicitAcks).toEqual([]);
    expect(result.ackAll).toBe(false);
    expect(result.retryBatch.retry).toBe(true);
  });
});
