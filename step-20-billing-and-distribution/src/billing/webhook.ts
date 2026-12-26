// POST /stripe/webhook: the ONLY code that changes a company's plan (step 20).
//
//   1. The signature is checked on the raw body. Nothing in the request is
//      used before that.
//   2. The company comes from our own record of the Checkout session, through
//      one narrow lookup (src/db/billing-lookup.ts). Never from metadata, which
//      is only text somebody put on the session.
//   3. From there on it is one transaction for that company, with its plan
//      locked: skip an event already handled, ignore one older than the last
//      one applied, ask Stripe what the subscription is NOW, save the plan and
//      the event together.
//
// If anything fails, nothing is saved and the answer is 500, so Stripe sends
// the event again. Stripe also sends events twice, late and out of order; the
// rules in 3 make all of that harmless.

import { companyForCheckout } from "../db/billing-lookup";
import { errorForLog } from "../security/log";
import { refreshPlan } from "./gate";
import { isPaid } from "./plans";
import { type EventOutcome, endSession, eventSeen, forBilling, listPlans, lockCompanyPlan, recordEvent, setCompanyPlan } from "./store";
import { BillingError, readSubscription, sessionOfSubscription, type StripeEvent, type SubscriptionState, subscriptionOfSession, verifyEvent } from "./stripe";

const SESSION_EVENTS: ReadonlySet<string> = new Set(["checkout.session.completed", "checkout.session.expired"]);
const SUBSCRIPTION_EVENTS: ReadonlySet<string> = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);

export type Handled = EventOutcome | "duplicate" | "not_ours" | "ignored_type";

// `request` has already been held to a size limit (src/index.ts).
export async function stripeWebhook(request: Request): Promise<Response> {
  const body = await request.text();
  let event: StripeEvent | undefined;
  try {
    const verified = await verifyEvent(body, request.headers.get("stripe-signature"));
    if (!verified.ok) {
      console.warn({ event: "stripe.refused", reason: verified.reason });
      return Response.json({ error: verified.reason }, { status: 400 });
    }
    event = verified.event;
    const { outcome, orgId } = await handleEvent(event);
    console.log({ event: "stripe.handled", stripeEvent: event.id, type: event.type, outcome, orgId });
    return Response.json({ received: true });
  } catch (error) {
    console.error({ event: "stripe.failed", stripeEvent: event?.id, type: event?.type, ...errorForLog(error) });
    return Response.json({ error: "Not handled. Send it again later." }, { status: 500 });
  }
}

export async function handleEvent(event: StripeEvent): Promise<{ outcome: Handled; orgId?: string }> {
  const aboutSession = SESSION_EVENTS.has(event.type);
  if (!aboutSession && !SUBSCRIPTION_EVENTS.has(event.type)) return { outcome: "ignored_type" };

  // A later event names only the subscription, so ask Stripe which Checkout
  // session it was bought in: the session is what we have on record.
  const sessionId = aboutSession ? event.objectId : await sessionOfSubscription(event.objectId);
  const orgId = sessionId === null ? null : await companyForCheckout(sessionId);
  if (sessionId === null || orgId === null) return { outcome: "not_ours" };

  const result = await forBilling(orgId, (db) => apply(db, orgId, sessionId, event), { write: true });
  if (typeof result !== "string") throw result.failed;
  // The company's usage object keeps a copy of the plan: hand it the new one, so
  // the next call already has the new limits. Also for a repeated event, because
  // the first try may have saved the plan and then failed here.
  await refreshPlan({ orgId });
  return { outcome: result, orgId };
}

// `failed`: Stripe couldn't tell us the subscription's state. It is returned,
// not thrown, because the database helper would turn it into a database error. The plan
// and the event are not saved, so Stripe's next try starts again.
async function apply(
  db: Parameters<typeof lockCompanyPlan>[0],
  orgId: string,
  sessionId: string,
  event: StripeEvent,
): Promise<Handled | { failed: unknown }> {
  const current = await lockCompanyPlan(db, orgId);
  if (await eventSeen(db, orgId, event.id)) return "duplicate";
  const record = async (outcome: EventOutcome, planId = current.planId) => {
    await recordEvent(db, orgId, event, outcome, planId);
    return outcome;
  };

  if (event.type === "checkout.session.expired") {
    await endSession(db, orgId, sessionId, "expired");
    return record("unchanged");
  }
  if (event.type === "checkout.session.completed") await endSession(db, orgId, sessionId, "completed");

  // Nothing is lost by ignoring an older event: when the newer one was
  // applied, the plan was read from Stripe, not from that event.
  if (current.lastEventAt !== null && event.createdAt < current.lastEventAt) return record("older");

  // Asked while the plan is locked, so of two events handled at once, the one
  // saved last also asked last.
  let subscription: SubscriptionState;
  try {
    const id = SUBSCRIPTION_EVENTS.has(event.type) ? event.objectId : await subscriptionOfSession(sessionId);
    if (id === null) throw new BillingError("The paid Checkout session has no subscription.");
    subscription = await readSubscription(id);
  } catch (error) {
    return { failed: error };
  }

  // A company has one subscription at a time (src/billing/checkout.ts), so
  // this shouldn't happen. If it does, the plan they have stays, and a person
  // must look: they may be paying twice.
  if (current.subscriptionId !== null && current.subscriptionId !== subscription.id && isPaid(current.status)) {
    console.error({ event: "billing.second_subscription", orgId, stripeEvent: event.id });
    return record("other_subscription");
  }

  const planId = isPaid(subscription.status) ? (await listPlans(db)).find((plan) => plan.productId === subscription.productId)?.id : "free";
  if (planId === undefined) return { failed: new BillingError("The subscription is for a product that isn't one of our plans.") };

  await setCompanyPlan(db, orgId, {
    planId,
    status: subscription.status,
    customerId: subscription.customerId,
    subscriptionId: subscription.id,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    currentPeriodEnd: subscription.currentPeriodEnd,
    lastEventAt: event.createdAt,
  });
  return record("applied", planId);
}
