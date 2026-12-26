// The price list, as the public plans page shows it and as
// scripts/stripe-setup.ts creates it at Stripe.
//
// Neon's plans table (db/migrations/0018_billing.sql) is what the server
// enforces. This copy exists because /plans is open to anyone: reading Neon
// for every visitor, or every bot, would keep the database awake and cost
// money. test/billing-checkout.test.ts fails if the two ever differ.

export interface Plan {
  id: string;
  rank: number;
  name: string;
  priceCents: number; // US cents a month
  toolCalls: number; // the monthly limits, per company
  reportMonths: number;
  importRows: number;
  productId: string | null; // the product's ID at Stripe; null for a free plan
}

export const PRICE_LIST: readonly Plan[] = [
  { id: "free", rank: 0, name: "Free", priceCents: 0, toolCalls: 200, reportMonths: 12, importRows: 100, productId: null },
  { id: "pro", rank: 1, name: "Pro", priceCents: 2900, toolCalls: 3000, reportMonths: 60, importRows: 2000, productId: "stockroom_pro" },
  { id: "team", rank: 2, name: "Team", priceCents: 9900, toolCalls: 15000, reportMonths: 240, importRows: 20000, productId: "stockroom_team" },
];

// The subscription statuses that keep a paid plan, in Stripe's words. past_due
// is one: a card failed and Stripe is still trying it again. Anything else
// (canceled, unpaid, incomplete, paused, ...) means Free.
const PAID_STATUSES: ReadonlySet<string> = new Set(["active", "trialing", "past_due"]);

export function isPaid(status: string | null): boolean {
  return status !== null && PAID_STATUSES.has(status);
}
