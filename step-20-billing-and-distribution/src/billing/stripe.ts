// Everything the server says to Stripe, and the only file that reads the
// Stripe secrets (step 20):
//
//   STRIPE_SECRET_KEY      calls Stripe's API
//   STRIPE_WEBHOOK_SECRET  checks that a webhook really came from Stripe
//
// TEST MODE ONLY. A live key is refused here, so this server can't take real
// money by mistake.
//
// A new client for every request: the Worker keeps nothing between requests.

import { env } from "cloudflare:workers";
import Stripe from "stripe";

// Shown to an admin on the plans page, or answered to Stripe. Safe to show.
export class BillingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BillingError";
  }
}

const NOT_SET_UP = "Billing isn't set up on this server yet, so nothing was changed.";
// One of these calls runs while a database transaction is open, and Postgres
// ends an idle one after 10 seconds (migration 0006), so Stripe gets less.
const TIMEOUT_MS = 6_000;

function stripe(): Stripe {
  const key = env.STRIPE_SECRET_KEY;
  if (!key) throw new BillingError(NOT_SET_UP);
  if (!/^(sk|rk)_test_/.test(key)) {
    console.error({ event: "billing.live_key_refused" });
    throw new BillingError(NOT_SET_UP);
  }
  return new Stripe(key, { httpClient: Stripe.createFetchHttpClient(), timeout: TIMEOUT_MS, maxNetworkRetries: 0 });
}

// ---- The webhook's signature -----------------------------------------------

// What we use of an event. The rest of the body is never trusted for anything:
// the company comes from our own records, and the plan from Stripe's API.
export interface StripeEvent {
  id: string;
  type: string;
  createdAt: Date;
  // The Checkout session's or the subscription's ID, by type.
  objectId: string;
}

export type Verified = { ok: true; event: StripeEvent } | { ok: false; reason: "bad_signature" | "live_mode" };

// `body` must be the exact bytes Stripe sent: parsing it first and writing it
// back as JSON would change them, and the signature would never match. The SDK
// also refuses a signature older than 5 minutes, so a copied request can't be
// sent again later.
export async function verifyEvent(body: string, signature: string | null): Promise<Verified> {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new BillingError(NOT_SET_UP);
  if (signature === null) return { ok: false, reason: "bad_signature" };
  let event: Stripe.Event;
  try {
    // The async version: Workers check signatures with Web Crypto.
    event = await stripe().webhooks.constructEventAsync(body, signature, secret, undefined, Stripe.createSubtleCryptoProvider());
  } catch (error) {
    if (error instanceof BillingError) throw error;
    return { ok: false, reason: "bad_signature" };
  }
  if (event.livemode) return { ok: false, reason: "live_mode" };
  const { id: objectId } = event.data.object as { id?: string };
  return { ok: true, event: { id: event.id, type: event.type, createdAt: new Date(event.created * 1000), objectId: objectId ?? "" } };
}

// ---- Subscriptions ----------------------------------------------------------

export interface SubscriptionState {
  id: string;
  customerId: string;
  status: string;
  productId: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date | null;
}

// The subscription as it is NOW, asked from Stripe rather than read from the
// event: events can arrive late, twice or out of order.
export async function readSubscription(id: string): Promise<SubscriptionState> {
  const subscription = await stripe().subscriptions.retrieve(id);
  const item = subscription.items.data[0];
  return {
    id: subscription.id,
    customerId: idOf(subscription.customer),
    status: subscription.status,
    productId: item === undefined ? "" : idOf(item.price.product),
    // The customer portal may set a date instead of the flag; both mean "it ends".
    cancelAtPeriodEnd: subscription.cancel_at_period_end || subscription.cancel_at !== null,
    currentPeriodEnd: item === undefined ? null : new Date(item.current_period_end * 1000),
  };
}

// The Checkout session a subscription was bought in. Our record of the company
// is kept by session, so this is how a later event about the subscription
// finds it.
export async function sessionOfSubscription(subscriptionId: string): Promise<string | null> {
  const sessions = await stripe().checkout.sessions.list({ subscription: subscriptionId, limit: 1 });
  return sessions.data[0]?.id ?? null;
}

export async function subscriptionOfSession(sessionId: string): Promise<string | null> {
  const { subscription } = await stripe().checkout.sessions.retrieve(sessionId);
  return subscription === null ? null : idOf(subscription);
}

// ---- Checkout and the customer portal ---------------------------------------

export interface CheckoutRequest {
  checkoutId: string; // ours: also the idempotency key
  productId: string;
  priceCents: number;
  customerId: string | null; // a company that has paid before
  expiresAt: Date;
  successUrl: string;
  cancelUrl: string;
}

// Creates the session, or gets the same one back if this checkout already has
// one (two clicks at once): Stripe answers a repeated key with the first
// answer. That only works if every value is the same, so all of them come from
// our record of the checkout, never from who is asking.
export async function createCheckout(request: CheckoutRequest): Promise<{ sessionId: string; url: string }> {
  const client = stripe();
  const session = await client.checkout.sessions.create(
    {
      mode: "subscription",
      line_items: [{ price: await activePrice(client, request.productId, request.priceCents), quantity: 1 }],
      ...(request.customerId === null ? {} : { customer: request.customerId }),
      expires_at: Math.floor(request.expiresAt.getTime() / 1000),
      success_url: request.successUrl,
      cancel_url: request.cancelUrl,
    },
    { idempotencyKey: `checkout-${request.checkoutId}` },
  );
  return { sessionId: session.id, url: checkedUrl(session.url, "checkout.stripe.com") };
}

// The address of a session that is still open, or null if it was paid or has expired.
export async function openCheckoutUrl(sessionId: string): Promise<string | null> {
  const session = await stripe().checkout.sessions.retrieve(sessionId);
  return session.status === "open" ? checkedUrl(session.url, "checkout.stripe.com") : null;
}

// Closes an open session. False if it can't be closed, because it was paid.
export async function expireCheckout(sessionId: string): Promise<boolean> {
  const client = stripe();
  const { status } = await client.checkout.sessions.retrieve(sessionId);
  if (status === "open") return (await client.checkout.sessions.expire(sessionId)).status === "expired";
  return status === "expired";
}

// Stripe's own page for changing the plan, the card, or cancelling.
export async function createPortal(customerId: string, returnUrl: string): Promise<string> {
  const client = stripe();
  // The settings scripts/stripe-setup.ts made. Without them, the account's default.
  const configurations = await client.billingPortal.configurations.list({ active: true, limit: 100 });
  const ours = configurations.data.find((configuration) => configuration.metadata?.app === PORTAL_TAG);
  const session = await client.billingPortal.sessions.create({ customer: customerId, return_url: returnUrl, ...(ours ? { configuration: ours.id } : {}) });
  return checkedUrl(session.url, "billing.stripe.com");
}
export const PORTAL_TAG = "stockroom";

// The product's price today. It must be the price our plans table shows, or an
// admin could be charged something other than what the page said.
async function activePrice(client: Stripe, productId: string, priceCents: number): Promise<string> {
  const prices = await client.prices.list({ product: productId, active: true, limit: 100 });
  const price = prices.data.find(
    (p) => p.unit_amount === priceCents && p.currency === "usd" && p.recurring?.interval === "month" && p.recurring.interval_count === 1,
  );
  if (price === undefined) {
    console.error({ event: "billing.no_price", product: productId });
    throw new BillingError(NOT_SET_UP);
  }
  return price.id;
}

function idOf(value: string | { id: string }): string {
  return typeof value === "string" ? value : value.id;
}

// The browser is sent to this address, so it must be Stripe's.
function checkedUrl(url: string | null, host: string): string {
  if (url === null || new URL(url).protocol !== "https:" || new URL(url).host !== host) throw new BillingError("Stripe gave no payment page. Try again in a moment.");
  return url;
}
