// Starting a payment (step 20). Called only from the plans page
// (src/billing/pages.ts), after it has checked that the signed-in person is an
// admin of the company right now.
//
// One company, one checkout, one subscription. Two admins, two tabs or two
// clicks at once must not buy twice, so each decision is made while holding a
// lock on the company's plan, and a checkout that is already open is used again.

import { type Checkout, closeCheckout, companyPlan, forBilling, listPlans, lockCompanyPlan, newCheckout, openCheckout, recordSession } from "./store";
import { isPaid } from "./plans";
import { BillingError, createCheckout, createPortal, expireCheckout, openCheckoutUrl } from "./stripe";

// How long a checkout can be paid. Stripe's shortest is 30 minutes.
const CHECKOUT_MINUTES = 60;
// A checkout this close to its end isn't offered again.
const LEAST_LEFT_MS = 5 * 60_000;
// Stripe answers within seconds, so a checkout still without a session after
// this was abandoned halfway (the Worker stopped).
const STARTING_MS = 2 * 60_000;

const IN_PROGRESS = "Another admin is starting a payment for this company. Try again in a minute.";
const JUST_PAID = "A payment for this company has just been made. The plan changes as soon as Stripe confirms it, usually within a minute.";
const ALREADY_PAYING = "This company already has a paid plan. Use Manage billing to change or cancel it.";

// A refusal is returned, not thrown: the database helper turns anything thrown inside a
// transaction into a plain database error, and the admin should see the reason.
type Decision = { use: Checkout; productId: string; priceCents: number; customerId: string | null } | { replace: Checkout } | { refuse: string };

// Returns the address of Stripe's payment page.
export async function startCheckout(orgId: string, userId: string, planId: string, origin: string): Promise<string> {
  // Twice at most: the second time, the old checkout is out of the way.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const decision = await forBilling(orgId, (db) => decide(db, orgId, userId, planId), { write: true });
    if ("refuse" in decision) throw new BillingError(decision.refuse);
    if ("replace" in decision) {
      await replace(orgId, decision.replace);
      continue;
    }
    const { use: checkout, ...price } = decision;
    if (checkout.sessionId !== null) {
      const url = await openCheckoutUrl(checkout.sessionId);
      if (url !== null) return url;
      await replace(orgId, checkout); // it expired, or it was just paid
      continue;
    }
    let session: { sessionId: string; url: string };
    try {
      session = await createCheckout({
        checkoutId: checkout.checkoutId,
        ...price,
        expiresAt: checkout.expiresAt,
        successUrl: `${origin}/plans?checkout=done`,
        cancelUrl: `${origin}/plans?checkout=cancelled`,
      });
    } catch (error) {
      // Stripe repeats its first answer for a key, errors included, so the
      // next try needs a new checkout.
      await forBilling(orgId, (db) => closeCheckout(db, orgId, checkout.checkoutId), { write: true });
      throw error;
    }
    // Recorded BEFORE anyone gets the address, so no payment can arrive for a
    // session we don't know.
    await forBilling(orgId, (db) => recordSession(db, orgId, checkout.checkoutId, session.sessionId), { write: true });
    return session.url;
  }
  throw new BillingError(IN_PROGRESS);
}

async function decide(db: Parameters<typeof lockCompanyPlan>[0], orgId: string, userId: string, planId: string): Promise<Decision> {
  const current = await lockCompanyPlan(db, orgId);
  if (current.subscriptionId !== null && isPaid(current.status)) return { refuse: ALREADY_PAYING };
  const plan = (await listPlans(db)).find((p) => p.id === planId);
  if (!plan?.productId) return { refuse: "Choose a paid plan." };
  const price = { productId: plan.productId, priceCents: plan.priceCents, customerId: current.customerId };

  const open = await openCheckout(db, orgId);
  if (open === null) return { use: await newCheckout(db, orgId, userId, planId, CHECKOUT_MINUTES), ...price };
  const fresh = open.sessionId === null ? Date.now() - open.createdAt.getTime() < STARTING_MS : open.expiresAt.getTime() - Date.now() > LEAST_LEFT_MS;
  return fresh && open.planId === planId ? { use: open, ...price } : { replace: open };
}

// Takes an old checkout out of the way: closed at Stripe first, so it can't be
// paid after we stop counting on it.
async function replace(orgId: string, old: Checkout): Promise<void> {
  if (old.sessionId === null) {
    if (Date.now() - old.createdAt.getTime() < STARTING_MS) throw new BillingError(IN_PROGRESS);
  } else if (!(await expireCheckout(old.sessionId))) {
    throw new BillingError(JUST_PAID);
  }
  await forBilling(orgId, (db) => closeCheckout(db, orgId, old.checkoutId), { write: true });
}

// The address of Stripe's customer portal, for a company that has paid before.
export async function openPortal(orgId: string, origin: string): Promise<string> {
  const { customerId } = await forBilling(orgId, (db) => companyPlan(db, orgId));
  if (customerId === null) throw new BillingError("This company has no billing to manage yet. Choose a plan first.");
  return createPortal(customerId, `${origin}/plans`);
}
