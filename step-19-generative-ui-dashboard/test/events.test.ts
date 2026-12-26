// Step 15's events, end to end, against your step-19-dev branch:
//   - emitting: create_order records order.created in the same transaction
//     (a refused or rolled-back order records nothing), and the monthly target
//     sends sales.threshold_reached once per month per target, even when two
//     orders cross it at the same moment;
//   - delivery: the queue consumer POSTs an event only to webhooks of the
//     company's current members, once, signed, and retries what failed;
//   - the Events methods: events/list, events/poll and events/subscribe's
//     URL checks, and the Mcp-Name header.
//
// It writes, so it works in throwaway companies of its own, made as the
// owner before the tests and deleted after them. Webhooks never reach the
// network: the consumer is called with a fake fetch that answers both the
// DNS lookups and the POSTs.

import type { Client } from "@modelcontextprotocol/client";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { deliverEvent, handleEventBatch } from "../src/events/delivery";
import { type RecordedEvent, recordEvent, recordOrderEvents, recordTargetCheck } from "../src/events/outbox";
import { insertOrder, newOrderNo } from "../src/sales/create-order";
import { NEXT_STEPS_META_KEY, type NextStep } from "../src/events/next-steps";
import { namesFor } from "../src/names";
import { userState } from "../src/state/user-state-client";
import { ORDERS_TABLE_URI, SALES_CHART_URI, TASK_STATUS_URI } from "../src/widgets/uris";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { connectMemberOf, mcpClient } from "./helpers/oauth";
import { rpc } from "./helpers/tasks";
import { testWebhookSecret } from "./helpers/webhooks";

const suffix = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);
const SHOP = `test_events_shop_${suffix()}`; // orders through create_order
const TARGET = `test_events_target_${suffix()}`; // the monthly target
const OTHER = `test_events_other_${suffix()}`; // another company, for polling
const HOOKS = `test_events_hooks_${suffix()}`; // webhook delivery
const HOOKS_OTHER = `test_events_hooks_other_${suffix()}`;
const FLOW = `test_events_flow_${suffix()}`; // the example flow (prompt 5)
const ALL = [SHOP, TARGET, OTHER, HOOKS, HOOKS_OTHER, FLOW];
const shared = (orgId: string) => ({ orgId, database: "HYPERDRIVE" });

function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(),
  );
}

// A catalogue of two products and one customer, as the owner.
async function addCatalogue(orgId: string): Promise<void> {
  await withOwnerDb(async (db) => {
    await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Test Staples')", [orgId]);
    await db.query(
      `INSERT INTO products (org_id, category_id, name, list_price)
       SELECT $1::text, category_id, p.name, p.price FROM categories,
              (VALUES ('Basmati Rice 5kg', 1500.00), ('Green Tea', 300.00)) AS p(name, price)
        WHERE org_id = $1`,
      [orgId],
    );
    await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Test Mart', 'buyer@testmart.example', 'Lahore')", [orgId]);
  });
  await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
    .bind(orgId, orgId, orgId.replaceAll("_", "-"), new Date().toISOString())
    .run();
}

async function setTarget(orgId: string, target: number): Promise<void> {
  await withOwnerDb((db) =>
    db.query(
      `INSERT INTO company_playbook (org_id, monthly_target, product_terms, signoff_steps, updated_by)
       VALUES ($1, $2, '', '{}', 'test')
       ON CONFLICT (org_id) DO UPDATE SET monthly_target = EXCLUDED.monthly_target`,
      [orgId, target],
    ),
  );
}

type OutboxEvent = { name: string; data: Record<string, unknown>; actor_user_id: string; dedupe_key: string; event_id: string };
async function outbox(orgId: string, name?: string): Promise<OutboxEvent[]> {
  return withOwnerDb(async (db) => {
    const { rows } = await db.query<OutboxEvent>(
      `SELECT name, data, actor_user_id, dedupe_key, event_id::text AS event_id FROM event_outbox
        WHERE org_id = $1 AND ($2::text IS NULL OR name = $2) ORDER BY seq`,
      [orgId, name ?? null],
    );
    return rows;
  });
}

const textOf = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");

beforeAll(async () => {
  requireConnector();
  for (const orgId of [SHOP, TARGET, OTHER, FLOW]) await addCatalogue(orgId);
  for (const orgId of [HOOKS, HOOKS_OTHER]) {
    await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
      .bind(orgId, orgId, orgId.replaceAll("_", "-"), new Date().toISOString())
      .run();
  }
}, 60_000);

afterAll(async () => {
  await withOwnerDb(async (db) => {
    for (const table of ["event_outbox", "sales_reports", "company_playbook", "orders", "products", "categories", "customers"]) {
      await db.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [ALL]);
    }
  });
});

describe("order.created", { timeout: 60_000 }, () => {
  let client: Client;
  let memberId: string;

  beforeAll(async () => {
    const member = await connectMemberOf(SHOP);
    memberId = member.userId;
    client = await mcpClient(member.accessToken);
  }, 60_000);
  afterAll(() => client?.close());

  it("is recorded with the order, carrying the order's number, total and customer name, and who placed it", async () => {
    const result = await client.callTool({
      name: "create_order",
      arguments: { customer: "Test Mart", items: [{ product: "Green Tea", quantity: 3 }] },
    });
    expect(result.isError).toBeFalsy();
    const orderNo = (result.structuredContent as { order_no: string }).order_no;

    const events = await outbox(SHOP, "order.created");
    expect(events).toHaveLength(1);
    expect(events[0].data).toEqual({
      order_no: orderNo,
      order_date: today(),
      customer_name: "Test Mart",
      total: 900,
      currency: "PKR",
      line_count: 1,
    });
    // The envelope stays on our side: who caused it, never in the payload.
    expect(events[0].actor_user_id).toBe(memberId);
    expect(events[0].dedupe_key).toBe(orderNo);
  });

  it("isn't recorded for an order that was refused", async () => {
    const before = (await outbox(SHOP)).length;
    const result = await client.callTool({
      name: "create_order",
      arguments: { customer: "Nobody Ltd", items: [{ product: "Green Tea", quantity: 1 }] },
    });
    expect(textOf(result)).toContain("no customer");
    expect(await outbox(SHOP)).toHaveLength(before);
  });

  it("rolls back with its order: a transaction that fails after recording leaves no event", async () => {
    const orderNo = newOrderNo(today());
    const envelope = { orgId: SHOP, userId: memberId, requestId: "test-rollback" };
    await expect(
      forTenant(
        shared(SHOP),
        async (db) => {
          const saved = await insertOrder(db, SHOP, orderNo, {
            customer: "Test Mart",
            orderDate: today(),
            items: [{ product: "Green Tea", quantity: 1 }],
          });
          if (!saved.ok) throw new Error("the test order should save");
          await recordOrderEvents(db, envelope, saved.order);
          throw new Error("something failed before COMMIT");
        },
        { write: true },
      ),
    ).rejects.toThrow(); // forTenant reports it as a database error, after ROLLBACK
    expect((await outbox(SHOP)).filter((e) => e.dedupe_key === orderNo)).toEqual([]);
  });

  it("is recorded once per order: the same happening again is dropped", async () => {
    const [first] = await outbox(SHOP, "order.created");
    const again = await forTenant(
      shared(SHOP),
      (db) => recordEvent(db, { orgId: SHOP, userId: memberId, requestId: "test-again" }, "order.created", first.data as never),
      { write: true },
    );
    expect(again).toBeNull();
    expect(await outbox(SHOP, "order.created")).toHaveLength(1);
  });

  it("isn't sent for a company without a monthly target, which gets no sales.threshold_reached", async () => {
    expect(await outbox(SHOP, "sales.threshold_reached")).toEqual([]);
  });
});

describe("sales.threshold_reached", { timeout: 60_000 }, () => {
  let client: Client;
  const order = (quantity: number) =>
    client.callTool({ name: "create_order", arguments: { customer: "Test Mart", items: [{ product: "Basmati Rice 5kg", quantity }] } });
  const reached = () => outbox(TARGET, "sales.threshold_reached");

  beforeAll(async () => {
    await setTarget(TARGET, 5000);
    client = await mcpClient((await connectMemberOf(TARGET)).accessToken);
  }, 60_000);
  afterAll(() => client?.close());

  it("isn't sent while the month is under the target", async () => {
    await order(2); // 3,000 of 5,000
    expect(await reached()).toEqual([]);
  });

  it("is sent by the order that reaches the target, with the month, total and target", async () => {
    await order(2); // 6,000
    const events = await reached();
    expect(events).toHaveLength(1);
    expect(events[0].data).toEqual({ month: today().slice(0, 7), total: 6000, threshold: 5000, currency: "PKR" });
    expect(events[0].dedupe_key).toBe(`${today().slice(0, 7)}:5000.00`);
  });

  it("isn't sent again by later orders in the same month", async () => {
    await order(1); // 7,500
    expect(await reached()).toHaveLength(1);
  });

  it("is sent again when an admin raises the target and the month reaches the new one", async () => {
    await setTarget(TARGET, 9000);
    await order(1); // 9,000
    const events = await reached();
    expect(events).toHaveLength(2);
    expect(events[1].data).toMatchObject({ total: 9000, threshold: 9000 });
  });

  it("is sent exactly once when two orders at the same moment cross the target together", async () => {
    await setTarget(TARGET, 12000); // 9,000 now: either order alone leaves it under
    await Promise.all([order(1), order(1)]); // 10,500 and 12,000, whichever commits second
    const events = (await reached()).filter((e) => e.dedupe_key.endsWith(":12000.00"));
    expect(events).toHaveLength(1);
    expect(events[0].data).toMatchObject({ total: 12000, threshold: 12000 });
  });

  it("isn't sent for an order dated in an earlier month", async () => {
    const lastMonth = new Date(`${today().slice(0, 7)}-01T00:00:00Z`);
    lastMonth.setUTCDate(0);
    const day = lastMonth.toISOString().slice(0, 10);
    const result = await forTenant(
      shared(TARGET),
      (db) => recordTargetCheck(db, { orgId: TARGET, userId: "test-user", requestId: "test-last-month" }, day),
      { write: true },
    );
    expect(result).toBeNull();
  });
});

describe("webhook delivery", { timeout: 60_000 }, () => {
  // Three members, as their user IDs: two in HOOKS, one in HOOKS_OTHER.
  const ana = `user_ana_${suffix()}`;
  const bilal = `user_bilal_${suffix()}`;
  const dawood = `user_dawood_${suffix()}`;
  const posts: { url: string; headers: Headers; body: string }[] = [];
  let failWith: number | null = null;

  // Answers DNS lookups (a public address for every host) and records POSTs.
  const fakeFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith("https://cloudflare-dns.com/")) {
      const type = new URL(request.url).searchParams.get("type");
      const Answer = type === "A" ? [{ type: 1, data: "93.184.215.14" }] : [];
      return Response.json({ Status: 0, Answer });
    }
    posts.push({ url: request.url, headers: request.headers, body: await request.text() });
    return new Response("ok", { status: failWith ?? 200 });
  };

  async function subscribe(orgId: string, userId: string, url: string): Promise<string> {
    const id = `sub_test_${suffix()}`;
    const state = userState({ orgId, userId });
    await state.saveWebhook({
      id,
      eventName: "order.created",
      url,
      arguments: "{}",
      secret: testWebhookSecret(),
      expiresAt: Date.now() + 3_600_000,
    });
    await state.markWebhookVerified(id);
    return id;
  }

  // An order.created event in a company's outbox, as an order would leave it.
  async function anEvent(orgId: string): Promise<RecordedEvent> {
    const envelope = { orgId, userId: ana, requestId: `test-${suffix()}` };
    const data = {
      order_no: newOrderNo(today()),
      order_date: today(),
      customer_name: "Test Mart",
      total: 100,
      currency: "PKR",
      line_count: 1,
    };
    const recorded = await forTenant(shared(orgId), (db) => recordEvent(db, envelope, "order.created", data), { write: true });
    if (!recorded) throw new Error("the test event should be new");
    return recorded;
  }
  const messageFor = (event: RecordedEvent) => ({ v: 1 as const, tenant: event.envelope, eventId: event.eventId });
  const published = async (eventId: string) =>
    withOwnerDb(async (db) => (await db.query("SELECT 1 FROM event_outbox WHERE event_id = $1 AND published_at IS NOT NULL", [eventId])).rowCount);

  beforeAll(async () => {
    for (const [orgId, userId] of [[HOOKS, ana], [HOOKS, bilal], [HOOKS_OTHER, dawood]]) {
      const now = new Date().toISOString();
      await env.AUTH_DB.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)')
        .bind(userId, userId, `${userId}@example.com`, now, now)
        .run();
      // Step 16: only admins may subscribe a webhook (SECURITY.md R3), and
      // delivery checks it, so the subscribers here are admins.
      await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)")
        .bind(crypto.randomUUID(), orgId, userId, new Date().toISOString())
        .run();
    }
    await subscribe(HOOKS, ana, "https://hooks.acme.io/ana");
    await subscribe(HOOKS, bilal, "https://hooks.acme.io/bilal");
    await subscribe(HOOKS_OTHER, dawood, "https://hooks.acme.io/dawood");
  }, 60_000);

  it("POSTs an event to every subscribed member of its company, and to no other company, then marks it published", async () => {
    posts.length = 0;
    const event = await anEvent(HOOKS);
    const report = await deliverEvent(messageFor(event), env.AUTH_DB, fakeFetch);
    expect(report).toMatchObject({ outcome: "delivered", sent: 2, skipped: 0, retry: false });
    expect(posts.map((p) => p.url).sort()).toEqual(["https://hooks.acme.io/ana", "https://hooks.acme.io/bilal"]);
    // Signed, with the event ID as webhook-id, so a receiver can drop a copy.
    for (const post of posts) {
      expect(post.headers.get("webhook-id")).toBe(event.eventId);
      expect(post.headers.get("webhook-signature")).toMatch(/^v1,/);
      expect(post.headers.get("x-mcp-subscription-id")).toMatch(/^sub_test_/);
      const body = JSON.parse(post.body);
      expect(body).toMatchObject({ eventId: event.eventId, name: "order.created", data: { customer_name: "Test Mart" } });
      expect(JSON.stringify(body)).not.toContain(HOOKS); // the company never goes out
    }
    expect(await published(event.eventId)).toBe(1);
  });

  it("ignores a duplicate delivery of the same message: nothing is POSTed twice", async () => {
    const event = await anEvent(HOOKS);
    await deliverEvent(messageFor(event), env.AUTH_DB, fakeFetch);
    posts.length = 0;
    const again = await deliverEvent(messageFor(event), env.AUTH_DB, fakeFetch);
    expect(again).toMatchObject({ sent: 0, skipped: 2 });
    expect(posts).toEqual([]);
  });

  it("ignores a duplicate delivery through the queue's handler: two copies of one message in a batch, one POST", async () => {
    const event = await anEvent(HOOKS);
    posts.length = 0;
    const copy = (id: string) => ({ id, timestamp: new Date(), attempts: 1, body: messageFor(event) });
    const batch = createMessageBatch(namesFor(env.WORKER_NAME).eventQueue, [copy("first"), copy("again")]);
    const ctx = createExecutionContext();
    await handleEventBatch(batch, env, fakeFetch);
    const result = await getQueueResult(batch, ctx);
    expect(result.explicitAcks.sort()).toEqual(["again", "first"]); // both handled, neither retried
    const urls = posts.map((p) => p.url);
    expect(urls.length).toBeGreaterThan(0);
    expect(new Set(urls).size, "each webhook POSTed once").toBe(urls.length);
  });

  it("stops sending to a member removed from the company, whose subscription is still stored", async () => {
    await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?").bind(HOOKS, bilal).run();
    posts.length = 0;
    await deliverEvent(messageFor(await anEvent(HOOKS)), env.AUTH_DB, fakeFetch);
    expect(posts.map((p) => p.url)).toEqual(["https://hooks.acme.io/ana"]);
  });

  // Step 16 (authority at run time, SECURITY.md R6): demoted between
  // subscribing and the event, they get nothing, and their subscription,
  // secret included, is gone.
  it("drops a subscriber demoted from admin: no POST, and their subscription and secret are deleted", async () => {
    const carol = `user_carol_${suffix()}`;
    const now = new Date().toISOString();
    await env.AUTH_DB.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)')
      .bind(carol, carol, `${carol}@example.com`, now, now)
      .run();
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)")
      .bind(crypto.randomUUID(), HOOKS, carol, now)
      .run();
    await subscribe(HOOKS, carol, "https://hooks.acme.io/carol");
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(HOOKS, carol).run();

    posts.length = 0;
    await deliverEvent(messageFor(await anEvent(HOOKS)), env.AUTH_DB, fakeFetch);
    expect(posts.map((p) => p.url)).not.toContain("https://hooks.acme.io/carol");
    expect(await userState({ orgId: HOOKS, userId: carol }).webhooksFor("order.created")).toEqual([]);
  });

  it("finds nothing, and sends nothing, for a message naming another company with this company's event", async () => {
    const event = await anEvent(HOOKS);
    posts.length = 0;
    const forged = { v: 1 as const, tenant: { ...event.envelope, orgId: HOOKS_OTHER }, eventId: event.eventId };
    expect(await deliverEvent(forged, env.AUTH_DB, fakeFetch)).toMatchObject({ outcome: "not_found", sent: 0 });
    expect(posts).toEqual([]);
  });

  it("asks for another try when a webhook fails, leaves the event unpublished, then delivers it", async () => {
    const event = await anEvent(HOOKS);
    failWith = 503;
    const first = await deliverEvent(messageFor(event), env.AUTH_DB, fakeFetch);
    expect(first).toMatchObject({ sent: 0, retry: true });
    expect(await published(event.eventId)).toBe(0);
    failWith = null;
    const second = await deliverEvent(messageFor(event), env.AUTH_DB, fakeFetch);
    expect(second).toMatchObject({ sent: 1, retry: false });
    expect(await published(event.eventId)).toBe(1);
  });

  it("never POSTs to a subscription whose URL now resolves to a private address", async () => {
    const event = await anEvent(HOOKS);
    posts.length = 0;
    const privateDns: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.url.startsWith("https://cloudflare-dns.com/")) {
        const type = new URL(request.url).searchParams.get("type");
        return Response.json({ Status: 0, Answer: type === "A" ? [{ type: 1, data: "10.0.0.5" }] : [] });
      }
      return fakeFetch(input, init);
    };
    const report = await deliverEvent(messageFor(event), env.AUTH_DB, privateDns);
    expect(report).toMatchObject({ sent: 0, failed: 1, retry: false });
    expect(posts).toEqual([]);
  });
});

describe("the Events methods", { timeout: 60_000 }, () => {
  let shopToken: string;
  // Step 16: only an admin may subscribe a webhook (SECURITY.md R3), so the
  // subscribe tests below use an admin of SHOP to reach the URL checks.
  let shopAdminToken: string;
  let otherToken: string;
  let shopClient: Client;

  beforeAll(async () => {
    const shop = await connectMemberOf(SHOP);
    shopToken = shop.accessToken;
    shopAdminToken = (await connectMemberOf(SHOP, undefined, "admin")).accessToken;
    shopClient = await mcpClient(shopToken);
    otherToken = (await connectMemberOf(OTHER)).accessToken;
  }, 60_000);
  afterAll(() => shopClient?.close());

  it("server/discover declares Events both ways: the standard extension, and the top-level key ChatGPT's docs show", async () => {
    const { result, error } = await rpc(shopToken, "server/discover", {});
    expect(error).toBeUndefined();
    const capabilities = result?.capabilities as Record<string, unknown>;
    expect(capabilities.extensions).toMatchObject({ "io.modelcontextprotocol/events": {} });
    expect(capabilities.events).toEqual({});
  });

  it("events/list describes both events, offered by poll and webhook", async () => {
    const { result } = await rpc(shopToken, "events/list", {});
    const events = (result?.events ?? []) as { name: string; delivery: string[] }[];
    expect(events.map((e) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const event of events) expect(event.delivery).toEqual(["poll", "webhook"]);
  });

  it("events/poll starts from now, then returns the company's new events, and another company's poll never sees them", async () => {
    const start = await rpc(shopToken, "events/poll", { name: "order.created", arguments: {}, cursor: null });
    expect(start.result).toMatchObject({ events: [], hasMore: false, nextPollMs: 30_000 });
    const cursor = String(start.result?.cursor);
    const otherStart = String((await rpc(otherToken, "events/poll", { name: "order.created", cursor: null })).result?.cursor);

    const created = await shopClient.callTool({
      name: "create_order",
      arguments: { customer: "Test Mart", items: [{ product: "Green Tea", quantity: 1 }] },
    });
    const orderNo = (created.structuredContent as { order_no: string }).order_no;
    // Events are returned once they are 2 seconds old (SETTLE_SECONDS).
    await new Promise((resolve) => setTimeout(resolve, 2_500));

    const next = await rpc(shopToken, "events/poll", { name: "order.created", arguments: {}, cursor });
    const events = (next.result?.events ?? []) as { eventId: string; name: string; data: { order_no: string } }[];
    expect(events.map((e) => e.data.order_no)).toEqual([orderNo]);
    expect(Number(next.result?.cursor)).toBeGreaterThan(Number(cursor));

    // From before the order, by its own cursor and by the shop's: nothing of the shop's.
    for (const from of [otherStart, cursor]) {
      const other = await rpc(otherToken, "events/poll", { name: "order.created", cursor: from });
      expect(other.result?.events).toEqual([]);
    }
  });

  it("refuses an unknown event, arguments, and a cursor that isn't a position", async () => {
    expect((await rpc(shopToken, "events/poll", { name: "order.deleted", cursor: null })).error?.code).toBe(-32602);
    expect((await rpc(shopToken, "events/poll", { name: "order.created", arguments: { min: 1 }, cursor: null })).error?.code).toBe(-32602);
    expect((await rpc(shopToken, "events/poll", { name: "order.created", cursor: "1; DROP TABLE" })).error?.code).toBe(-32602);
  });

  it("list_recent_events, the fallback, gives the same events newest first, with next steps, and pages back", async () => {
    type Recent = { events: { event_id: string; name: string; timestamp: string; next_steps: { tool: string }[] }[]; next_cursor: string | null };
    const tool = (await shopClient.listTools()).tools.find((t) => t.name === "list_recent_events");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });

    const all = (await shopClient.callTool({ name: "list_recent_events", arguments: { name: "order.created" } })).structuredContent as Recent;
    expect(all.events.length).toBeGreaterThan(1);
    const times = all.events.map((e) => e.timestamp);
    expect([...times].sort().reverse()).toEqual(times);
    for (const event of all.events) expect(event.next_steps.map((s) => s.tool)).toEqual(["list_orders"]);

    // The same events events/poll gives.
    const polled = await rpc(shopToken, "events/poll", { name: "order.created", cursor: "0", maxEvents: 100 });
    const polledIds = ((polled.result?.events ?? []) as { eventId: string }[]).map((e) => e.eventId);
    for (const event of all.events) expect(polledIds).toContain(event.event_id);

    // Paging back, one at a time.
    const first = (await shopClient.callTool({ name: "list_recent_events", arguments: { name: "order.created", limit: 1 } })).structuredContent as Recent;
    expect(first.next_cursor).not.toBeNull();
    const second = (await shopClient.callTool({
      name: "list_recent_events",
      arguments: { name: "order.created", limit: 1, cursor: first.next_cursor },
    })).structuredContent as Recent;
    expect(second.events[0].event_id).toBe(all.events[1].event_id);

    // Another company's member gets none of them.
    const other = await mcpClient(otherToken);
    try {
      const theirs = (await other.callTool({ name: "list_recent_events", arguments: { days: 30, limit: 50 } })).structuredContent as Recent;
      const shopIds = new Set(all.events.map((e) => e.event_id));
      expect(theirs.events.filter((e) => shopIds.has(e.event_id))).toEqual([]);
    } finally {
      await other.close();
    }
  });

  it("refuses an Mcp-Name header that doesn't match params.name, with 400 and HeaderMismatch", async () => {
    const answer = await rpc(shopToken, "events/poll", { name: "order.created", cursor: null }, { mcpName: "sales.threshold_reached" });
    expect(answer.status).toBe(400);
    expect(answer.error?.code).toBe(-32020);
  });

  it("events/subscribe refuses a webhook that isn't https or points at a private or local address, before any network call", async () => {
    const secret = testWebhookSecret();
    for (const url of ["http://hooks.acme.io/x", "https://10.0.0.5/x", "https://localhost/x", "https://[::1]/x", "https://169.254.169.254/latest"]) {
      const answer = await rpc(shopAdminToken, "events/subscribe", {
        name: "order.created",
        arguments: {},
        delivery: { mode: "webhook", url, secret },
      });
      expect({ url, code: answer.error?.code }).toEqual({ url, code: -32602 });
    }
  });

  it("events/subscribe refuses a weak secret and any mode but webhook", async () => {
    const base = { name: "order.created", arguments: {} };
    const weak = await rpc(shopAdminToken, "events/subscribe", { ...base, delivery: { mode: "webhook", url: "https://hooks.acme.io/x", secret: "hunter2" } });
    expect(weak.error?.message).toContain("whsec_");
    const push = await rpc(shopAdminToken, "events/subscribe", { ...base, delivery: { mode: "push" } });
    expect(push.error?.message).toContain("events/poll");
  });
});

// The example flow (prompt 5), the way a client with Events would see it:
// an order crosses the monthly target; the model polls, finds
// sales.threshold_reached with its next steps; it asks the user, then starts
// the month's report as a task (the TaskStatus widget) and shows the month's
// sales chart (the SalesChart widget); and order.created leads to the orders
// table. Every suggested call is made here exactly as suggested, so a
// suggestion the tool would refuse fails this test.
describe("the example flow: from an event to a report task or a widget", { timeout: 90_000 }, () => {
  let token: string;
  let client: Client;
  type Polled = { eventId: string; name: string; data: Record<string, unknown>; _meta: { [NEXT_STEPS_META_KEY]: NextStep[] } };
  const poll = async (name: string, cursor: string | null) =>
    (await rpc(token, "events/poll", { name, arguments: {}, cursor })).result as { events: Polled[]; cursor: string };

  beforeAll(async () => {
    await setTarget(FLOW, 1000);
    const member = await connectMemberOf(FLOW);
    token = member.accessToken;
    client = await mcpClient(token);
  }, 60_000);
  afterAll(() => client?.close());

  it("runs from an order to the report task, the sales chart and the orders table", async () => {
    // 1. The client starts polling both events from now.
    const targetFrom = (await poll("sales.threshold_reached", null)).cursor;
    const ordersFrom = (await poll("order.created", null)).cursor;

    // 2. Someone records an order that takes the month past its target.
    const created = await client.callTool({
      name: "create_order",
      arguments: { customer: "Test Mart", items: [{ product: "Basmati Rice 5kg", quantity: 1 }] },
    });
    const orderNo = (created.structuredContent as { order_no: string }).order_no;
    await new Promise((resolve) => setTimeout(resolve, 2_500)); // events settle for 2 s

    // 3. The next poll brings sales.threshold_reached, with its next steps.
    const [reached] = (await poll("sales.threshold_reached", targetFrom)).events;
    const month = today().slice(0, 7);
    expect(reached.data).toMatchObject({ month, total: 1500, threshold: 1000 });
    const steps = reached._meta[NEXT_STEPS_META_KEY];
    expect(steps.map((s) => [s.tool, s.ask_user_first, s.widget])).toEqual([
      ["generate_sales_report", true, TASK_STATUS_URI],
      ["get_sales_summary", false, SALES_CHART_URI],
    ]);

    // 4. The model asks; the user says yes; it starts the report exactly as
    //    suggested. A client with Tasks gets a task, shown by TaskStatus.
    const [report, chart] = steps;
    const started = await rpc(token, "tools/call", { name: report.tool, arguments: report.arguments });
    expect(started.result).toMatchObject({ resultType: "task", status: "working" });

    // 5. The chart needs no permission: it only reads.
    const summary = await client.callTool({ name: chart.tool, arguments: chart.arguments });
    expect(summary.isError).toBeFalsy();
    expect((summary.structuredContent as { rows: { product?: string }[] }).rows.map((r) => r.product)).toContain("Basmati Rice 5kg");

    // 6. order.created leads to the orders table, with the new order in it.
    const [order] = (await poll("order.created", ordersFrom)).events;
    const [show] = order._meta[NEXT_STEPS_META_KEY];
    expect(show).toMatchObject({ tool: "list_orders", ask_user_first: false, widget: ORDERS_TABLE_URI });
    const listed = await client.callTool({ name: show.tool, arguments: show.arguments });
    expect((listed.structuredContent as { orders: { order_no: string }[] }).orders.map((o) => o.order_no)).toContain(orderNo);

    // 7. Each suggested widget is the one its tool really shows.
    const { tools } = await client.listTools();
    for (const step of [report, chart, show]) {
      const tool = tools.find((t) => t.name === step.tool);
      expect({ tool: step.tool, ui: (tool?._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri }).toEqual({
        tool: step.tool,
        ui: step.widget,
      });
    }
  });

  it("never puts text people typed into a suggested call", async () => {
    const [order] = (await poll("order.created", "0")).events;
    const args = JSON.stringify(order._meta[NEXT_STEPS_META_KEY].map((s) => s.arguments));
    expect(args).not.toContain("Test Mart");
  });
});
