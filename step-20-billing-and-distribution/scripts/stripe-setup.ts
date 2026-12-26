// Creates Stockroom's products, prices and customer portal settings at Stripe,
// in TEST MODE only.
//
//   npm run stripe:setup
//
// It reads the price list from src/billing/plans.ts and your STRIPE_SECRET_KEY
// from .dev.vars. Running it again changes nothing that is already right: a
// product has an ID we choose, and a price is matched by its amount. If a
// price changes, it makes the new price and stops offering the old one;
// companies already paying keep the old price.
//
// It runs on your computer. The key is never printed, and a live key is refused.

import Stripe from "stripe";
import { type Plan, PRICE_LIST } from "../src/billing/plans.ts";

const PORTAL_TAG = "stockroom"; // the same as in src/billing/stripe.ts, which looks for it
const paidPlans = PRICE_LIST.filter((plan): plan is Plan & { productId: string } => plan.productId !== null);

function client(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set. Paste your test-mode secret key into .dev.vars first.");
  if (!/^(sk|rk)_test_/.test(key)) throw new Error("That isn't a test-mode key. Use the one that starts with sk_test_.");
  return new Stripe(key);
}

async function product(stripe: Stripe, plan: Plan & { productId: string }): Promise<void> {
  const details = {
    name: `Stockroom ${plan.name}`,
    description: `${plan.toolCalls} tool calls, ${plan.reportMonths} report months and ${plan.importRows} imported rows a month, for one company.`,
  };
  try {
    const found = await stripe.products.retrieve(plan.productId);
    if (found.name !== details.name || found.description !== details.description || !found.active) {
      await stripe.products.update(plan.productId, { ...details, active: true });
    }
  } catch (error) {
    if (!(error instanceof Stripe.errors.StripeInvalidRequestError) || error.code !== "resource_missing") throw error;
    await stripe.products.create({ id: plan.productId, ...details });
  }
}

async function price(stripe: Stripe, plan: Plan & { productId: string }): Promise<string> {
  const { data } = await stripe.prices.list({ product: plan.productId, active: true, limit: 100 });
  const right = (p: Stripe.Price) =>
    p.unit_amount === plan.priceCents && p.currency === "usd" && p.recurring?.interval === "month" && p.recurring.interval_count === 1;
  const current =
    data.find(right) ??
    (await stripe.prices.create({ product: plan.productId, unit_amount: plan.priceCents, currency: "usd", recurring: { interval: "month" } }));
  for (const old of data.filter((p) => !right(p))) await stripe.prices.update(old.id, { active: false });
  return current.id;
}

// What an admin may do on Stripe's page: change the card, switch between our
// paid plans, and cancel at the end of the month already paid for.
async function portal(stripe: Stripe, prices: Map<string, string>): Promise<void> {
  const features = {
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    subscription_cancel: { enabled: true, mode: "at_period_end" as const },
    subscription_update: {
      enabled: true,
      default_allowed_updates: ["price" as const],
      proration_behavior: "create_prorations" as const,
      products: [...prices].map(([id, priceId]) => ({ product: id, prices: [priceId] })),
    },
  };
  const { data } = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const found = data.find((configuration) => configuration.metadata?.app === PORTAL_TAG);
  if (found) await stripe.billingPortal.configurations.update(found.id, { features });
  else await stripe.billingPortal.configurations.create({ features, metadata: { app: PORTAL_TAG } });
}

const stripe = client();
const prices = new Map<string, string>();
for (const plan of paidPlans) {
  await product(stripe, plan);
  prices.set(plan.productId, await price(stripe, plan));
  console.log(`✓ ${plan.name}: product ${plan.productId}, price ${prices.get(plan.productId)}, $${plan.priceCents / 100} a month`);
}
await portal(stripe, prices);
console.log("✓ Customer portal: change card, switch plan, cancel at the end of the month");
