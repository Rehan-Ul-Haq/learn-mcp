// One user can't see, or touch, another user's things (step 17, gap B): two
// people signed in through the real OAuth flow, calling the server over MCP,
// against your step-20-dev branch. tests/tenancy/cross-tenant.test.ts covers
// two companies; this file covers two people in the SAME company, and one
// person in two companies.
//
// Webhooks never reach the network: global fetch is replaced by a receiver
// that answers the DNS lookups, echoes the verification challenge and records
// every POST. (Neon isn't reached with fetch, so it isn't affected.)

import type { Client } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db/tenant";
import { deliverEvent } from "../src/events/delivery";
import { recordEvent } from "../src/events/outbox";
import { MAX_WEBHOOKS } from "../src/state/user-state";
import { userState } from "../src/state/user-state-client";
import { callConfirmed } from "./helpers/confirm";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { connectBrowser, connectMemberOf, connectNewUser, type Connection, createCompany, mcpClient } from "./helpers/oauth";
import { putOnPlan } from "./helpers/plan";
import { rpc } from "./helpers/tasks";
import { testWebhookSecret } from "./helpers/webhooks";

type Result = Awaited<ReturnType<Client["callTool"]>>;
const textOf = (result: Result) => (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");
const suffix = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);

const companies: string[] = []; // every company this file wrote to, for the clean-up
const clients: Client[] = [];
async function connect(user: Connection): Promise<Client> {
  const client = await mcpClient(user.accessToken);
  clients.push(client);
  return client;
}

// One customer and one product, named after the company's `label`, as the owner.
async function addCatalogue(orgId: string, label: string): Promise<void> {
  companies.push(orgId);
  await withOwnerDb(async (db) => {
    await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Test Staples')", [orgId]);
    await db.query(
      `INSERT INTO products (org_id, category_id, name, list_price)
       SELECT $1::text, category_id, $2, 300.00 FROM categories WHERE org_id = $1`,
      [orgId, `${label} Tea`],
    );
    await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, 'Lahore')", [
      orgId,
      `${label} Mart`,
      `buyer@${label.toLowerCase()}.example`,
    ]);
  });
}

beforeAll(() => requireConnector());

afterAll(async () => {
  await Promise.all(clients.map((client) => client.close()));
  await withOwnerDb(async (db) => {
    for (const table of ["event_outbox", "order_imports", "sales_reports", "orders", "products", "categories", "customers"]) {
      await db.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [companies]);
    }
  });
});

describe("two people in one company", { timeout: 90_000 }, () => {
  let ana: Connection; // an admin, whose things the others try to reach
  let bilal: Connection; // a plain member
  let carol: Connection; // a second admin
  let anaClient: Client;
  let bilalClient: Client;
  let carolClient: Client;

  beforeAll(async () => {
    ana = await connectNewUser();
    await addCatalogue(ana.orgId, "Ana");
    await putOnPlan(ana.orgId);
    bilal = await connectMemberOf(ana.orgId);
    carol = await connectMemberOf(ana.orgId, undefined, "admin");
    [anaClient, bilalClient, carolClient] = [await connect(ana), await connect(bilal), await connect(carol)];
  }, 60_000);

  it("a draft order is its owner's alone: a colleague can't see it, clear it or submit it", async () => {
    await anaClient.callTool({ name: "add_to_draft", arguments: { customer: "Ana Mart", items: [{ product: "Ana Tea", quantity: 7 }] } });
    for (const other of [bilalClient, carolClient]) {
      expect((await other.callTool({ name: "view_draft", arguments: {} })).structuredContent).toMatchObject({ customer: null, items: [] });
      expect((await other.callTool({ name: "submit_draft", arguments: {} })).isError).toBe(true);
      await callConfirmed(other, "clear_draft", {});
    }
    // The control: after all that, Ana's draft is still there.
    expect((await anaClient.callTool({ name: "view_draft", arguments: {} })).structuredContent).toMatchObject({
      items: [{ product: "Ana Tea", quantity: 7 }],
    });
  });

  it("an import is its starter's alone, even from another admin", async () => {
    const csv = "order_ref,order_date,customer,product,quantity\nTU-1,2024-06-15,Ana Mart,Ana Tea,1";
    const started = await callConfirmed(anaClient, "bulk_import_orders", { csv });
    expect(started.isError, textOf(started)).toBeFalsy();
    const importId = (started.structuredContent as { import_id: string }).import_id;
    expect((await anaClient.callTool({ name: "get_import_status", arguments: { import_id: importId } })).isError).toBeFalsy(); // the control
    for (const other of [bilalClient, carolClient]) {
      expect(textOf(await other.callTool({ name: "get_import_status", arguments: { import_id: importId } }))).toContain("You have no import with ID");
      expect(textOf(await other.callTool({ name: "get_import_status", arguments: {} }))).toContain("haven't started any imports");
    }
  });

  it("a report is its starter's and the admins'; as a task, it is its starter's alone", async () => {
    const started = await rpc(ana.accessToken, "tools/call", {
      name: "generate_sales_report",
      arguments: { from_month: "2024-01", to_month: "2024-03" },
    });
    const taskId = String(started.result?.taskId);
    expect((await rpc(ana.accessToken, "tasks/get", { taskId })).error).toBeUndefined(); // the control
    // A plain colleague gets the answer an ID nobody used gets.
    const asked = await bilalClient.callTool({ name: "get_report_status", arguments: { report_id: taskId } });
    expect(textOf(asked)).toContain("You have no report with ID");
    // Another admin may see the report (she may have to approve it), on purpose...
    expect((await carolClient.callTool({ name: "get_report_status", arguments: { report_id: taskId } })).isError).toBeFalsy();
    // ...but nobody else can follow or cancel Ana's task.
    for (const other of [bilal, carol]) {
      expect((await rpc(other.accessToken, "tasks/get", { taskId })).error?.code).toBe(-32602);
      expect((await rpc(other.accessToken, "tasks/cancel", { taskId })).error?.code).toBe(-32602);
    }
  });
});

describe("two admins' webhooks", { timeout: 90_000 }, () => {
  const HOOK = "https://hooks.acme.io/shared";
  const posts: { url: string; subscription: string | null }[] = [];
  let answerWith = 200;
  let ana: Connection;
  let bilal: Connection;

  const receiver: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith("https://cloudflare-dns.com/")) {
      const v4 = new URL(request.url).searchParams.get("type") === "A";
      return Response.json({ Status: 0, Answer: v4 ? [{ type: 1, data: "93.184.215.14" }] : [] });
    }
    const body = (await request.json()) as { type?: string; challenge?: string };
    if (body.type === "verification") return Response.json({ challenge: body.challenge });
    posts.push({ url: request.url, subscription: request.headers.get("x-mcp-subscription-id") });
    return new Response("ok", { status: answerWith });
  };

  const subscribe = (user: Connection, url: string) =>
    rpc(user.accessToken, "events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url, secret: testWebhookSecret() } });
  const unsubscribe = (user: Connection, url: string) =>
    rpc(user.accessToken, "events/unsubscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url } });

  // Records one order.created and hands it to the consumer's delivery code.
  async function announceAnOrder() {
    posts.length = 0;
    const envelope = { orgId: ana.orgId, userId: ana.userId, requestId: `test-${suffix()}` };
    const event = await forTenant(
      { orgId: ana.orgId, database: "HYPERDRIVE" },
      (db) =>
        recordEvent(db, envelope, "order.created", {
          order_no: `TU-${suffix().toUpperCase()}`,
          order_date: "2026-12-01",
          customer_name: "Test Mart",
          total: 100,
          currency: "PKR",
          line_count: 1,
        }),
      { write: true },
    );
    if (!event) throw new Error("the test event should be new");
    return deliverEvent({ v: 1, tenant: envelope, eventId: event.eventId }, env.AUTH_DB, receiver);
  }

  beforeAll(async () => {
    ana = await connectNewUser();
    companies.push(ana.orgId);
    bilal = await connectMemberOf(ana.orgId, undefined, "admin");
  }, 60_000);
  beforeEach(() => {
    answerWith = 200;
    vi.spyOn(globalThis, "fetch").mockImplementation(receiver);
  });
  afterEach(() => vi.restoreAllMocks());

  it("one admin unsubscribing a URL leaves the other admin's subscription to the same URL working", async () => {
    const [anas, bilals] = [await subscribe(ana, HOOK), await subscribe(bilal, HOOK)];
    expect([anas.error, bilals.error]).toEqual([undefined, undefined]);
    expect(anas.result?.id).not.toBe(bilals.result?.id);
    await announceAnOrder();
    expect(posts.map((p) => p.subscription).sort()).toEqual([anas.result?.id, bilals.result?.id].sort()); // the control

    expect((await unsubscribe(bilal, HOOK)).error).toBeUndefined();
    await announceAnOrder();
    expect(posts).toEqual([{ url: HOOK, subscription: anas.result?.id }]);
  });

  it("a receiver that answers 410 Gone is unsubscribed, and gets nothing more", async () => {
    answerWith = 410;
    expect(await announceAnOrder()).toMatchObject({ sent: 0, failed: 1, retry: false });
    answerWith = 200;
    await announceAnOrder();
    expect(posts).toEqual([]);
    expect(await userState(ana).webhooksFor("order.created")).toEqual([]);
  });

  it(`refuses a user's webhook number ${MAX_WEBHOOKS + 1}, without counting a colleague's, until one is removed`, async () => {
    const url = (n: number) => `https://hooks.acme.io/many/${n}`;
    for (let n = 1; n <= MAX_WEBHOOKS; n++) expect((await subscribe(ana, url(n))).error, `webhook ${n}`).toBeUndefined();
    expect((await subscribe(ana, url(MAX_WEBHOOKS + 1))).error?.message).toContain(`already have ${MAX_WEBHOOKS} webhook subscriptions`);
    expect((await subscribe(bilal, url(1))).error).toBeUndefined();
    await unsubscribe(ana, url(1));
    expect((await subscribe(ana, url(MAX_WEBHOOKS + 1))).error).toBeUndefined();
  });
});

describe("one person in two companies", { timeout: 90_000 }, () => {
  it("each connection works in its own company only: orders, draft and events stay apart", async () => {
    // Signed up with a personal company, and the admin of a second one too.
    const first = await connectNewUser();
    const second = await connectBrowser(first.browser, first.userId, await createCompany(first.userId, "Second Company"));
    expect(second.userId).toBe(first.userId);
    expect(second.orgId).not.toBe(first.orgId);
    await addCatalogue(first.orgId, "First");
    await addCatalogue(second.orgId, "Second");
    const [inFirst, inSecond] = [await connect(first), await connect(second)];

    const order = async (client: Client, label: string) => {
      const saved = await client.callTool({
        name: "create_order",
        arguments: { customer: `${label} Mart`, items: [{ product: `${label} Tea`, quantity: 1 }] },
      });
      expect(saved.isError, textOf(saved)).toBeFalsy();
      return (saved.structuredContent as { order_no: string }).order_no;
    };
    const orderNos = { First: await order(inFirst, "First"), Second: await order(inSecond, "Second") };
    await inFirst.callTool({ name: "add_to_draft", arguments: { items: [{ product: "First Tea", quantity: 3 }] } });

    for (const [client, mine] of [[inFirst, "First"], [inSecond, "Second"]] as const) {
      const orders = (await client.callTool({ name: "list_orders", arguments: {} })).structuredContent as { orders: { order_no: string }[] };
      expect(orders.orders.map((o) => o.order_no)).toEqual([orderNos[mine]]);
      const recent = (await client.callTool({ name: "list_recent_events", arguments: { name: "order.created" } })).structuredContent as {
        events: { data: { order_no: string } }[];
      };
      expect(recent.events.map((e) => e.data.order_no)).toEqual([orderNos[mine]]);
    }
    // The same person's draft, but it belongs to the first company.
    expect((await inSecond.callTool({ name: "view_draft", arguments: {} })).structuredContent).toMatchObject({ items: [] });
  });
});
