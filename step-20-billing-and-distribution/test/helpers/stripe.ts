// A pretend Stripe for the billing tests: it answers the API calls the server
// makes, and signs webhooks the way Stripe does. No test reaches the real one.
//
// The state is what "Stripe knows": a test changes a subscription here, then
// sends (or doesn't send, or sends twice) the event about it.

import { env } from "cloudflare:workers";
import { vi } from "vitest";
import { call } from "./oauth";

export interface FakeSubscription {
  id: string;
  customer: string;
  status: string;
  product: string;
  cancel_at_period_end: boolean;
}
interface FakeSession {
  id: string;
  status: "open" | "complete" | "expired";
  subscription: string | null;
  product: string;
  customer: string | null;
  metadata: Record<string, string>;
}

const PRICES = [
  { id: "price_pro", product: "stockroom_pro", unit_amount: 2900 },
  { id: "price_team", product: "stockroom_team", unit_amount: 9900 },
].map((price) => ({ ...price, object: "price", currency: "usd", active: true, recurring: { interval: "month", interval_count: 1 } }));

export class FakeStripe {
  sessions = new Map<string, FakeSession>();
  subscriptions = new Map<string, FakeSubscription>();
  requests: { method: string; path: string; body: URLSearchParams; idempotencyKey: string | null }[] = [];
  failing = false; // true: every call answers 500
  private byKey = new Map<string, unknown>();

  // Takes over fetch. Call vi.restoreAllMocks() afterwards.
  install(): this {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => this.answer(new Request(input, init)));
    return this;
  }

  private async answer(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.host !== "api.stripe.com") throw new Error(`Unexpected outbound request in test: ${url.href}`);
    const body = new URLSearchParams(request.method === "POST" ? await request.text() : "");
    const path = url.pathname.replace(/^\/v1/, "");
    const key = request.headers.get("idempotency-key");
    this.requests.push({ method: request.method, path, body, idempotencyKey: key });
    if (this.failing) return Response.json({ error: { type: "api_error", message: "down" } }, { status: 500 });
    if (request.method === "POST" && key !== null && this.byKey.has(key)) return Response.json(this.byKey.get(key));
    const result = this.route(request.method, path, url.searchParams, body);
    if (result === undefined) return Response.json({ error: { type: "invalid_request_error", code: "resource_missing", message: "No such object" } }, { status: 404 });
    if (request.method === "POST" && key !== null) this.byKey.set(key, result);
    return Response.json(result);
  }

  private route(method: string, path: string, query: URLSearchParams, body: URLSearchParams): unknown {
    if (path === "/prices") return list(PRICES.filter((price) => price.product === query.get("product")));
    if (path === "/billing_portal/configurations") return list([]);
    if (path === "/billing_portal/sessions") return { id: "bps_1", url: `https://billing.stripe.com/p/${body.get("customer")}` };
    if (path === "/checkout/sessions" && method === "POST") {
      const id = `cs_test_${crypto.randomUUID().replaceAll("-", "")}`;
      const price = PRICES.find((p) => p.id === body.get("line_items[0][price]"));
      this.sessions.set(id, { id, status: "open", subscription: null, product: price?.product ?? "", customer: body.get("customer"), metadata: {} });
      return this.session(id);
    }
    if (path === "/checkout/sessions") return list([...this.sessions.values()].filter((s) => s.subscription === query.get("subscription")).map((s) => this.session(s.id)));
    const session = /^\/checkout\/sessions\/(\w+)(\/expire)?$/.exec(path);
    if (session) {
      const found = this.sessions.get(session[1]);
      if (found && session[2]) found.status = "expired";
      return found && this.session(found.id);
    }
    const subscription = /^\/subscriptions\/(\w+)$/.exec(path);
    if (subscription) return this.subscription(subscription[1]);
    return undefined;
  }

  private session(id: string) {
    const session = this.sessions.get(id)!;
    return { ...session, object: "checkout.session", url: session.status === "open" ? `https://checkout.stripe.com/c/pay/${id}` : null };
  }

  private subscription(id: string) {
    const found = this.subscriptions.get(id);
    if (!found) return undefined;
    const { product, ...rest } = found;
    const end = Math.floor(Date.now() / 1000) + 30 * 86_400;
    return { ...rest, object: "subscription", cancel_at: null, items: list([{ id: "si_1", current_period_end: end, price: { id: "price", product } }]) };
  }

  // Someone pays on Stripe's page.
  pay(sessionId: string): FakeSubscription {
    const session = this.sessions.get(sessionId)!;
    const unique = crypto.randomUUID().replaceAll("-", "");
    const subscription = { id: `sub_${unique}`, customer: session.customer ?? `cus_${unique}`, status: "active", product: session.product, cancel_at_period_end: false };
    this.subscriptions.set(subscription.id, subscription);
    session.status = "complete";
    session.subscription = subscription.id;
    return subscription;
  }
}

const list = (data: unknown[]) => ({ object: "list", data, has_more: false, url: "/" });

export interface EventInput {
  type: string;
  object: Record<string, unknown>;
  id?: string;
  created?: number; // seconds
  livemode?: boolean;
}

export function eventBody({ type, object, id = `evt_${crypto.randomUUID()}`, created = Math.floor(Date.now() / 1000), livemode = false }: EventInput): string {
  return JSON.stringify({ id, object: "event", type, created, livemode, data: { object } });
}

// The Stripe-Signature header: HMAC-SHA256 of "<time>.<body>".
export async function sign(body: string, { secret = env.STRIPE_WEBHOOK_SECRET as string, at = Math.floor(Date.now() / 1000) } = {}): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${at}.${body}`)));
  return `t=${at},v1=${Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export async function sendEvent(input: EventInput): Promise<Response> {
  const body = eventBody(input);
  return postWebhook(body, await sign(body));
}

export function postWebhook(body: string, signature: string | null): Promise<Response> {
  return call("/stripe/webhook", { method: "POST", headers: { "content-type": "application/json", ...(signature === null ? {} : { "stripe-signature": signature }) }, body });
}
