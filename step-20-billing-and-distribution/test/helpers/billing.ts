// What the billing tests share: companies with an admin's browser, and a
// pretend Stripe they can pay at.

import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { type CompanyPlan, companyPlan, forBilling } from "../../src/billing/store";
import { requireConnector, withOwnerDb } from "./db";
import { Browser, createCompany, signUp } from "./oauth";
import { FakeStripe, sendEvent } from "./stripe";

// A fresh one for every test (a live binding: import it by name).
export let stripe: FakeStripe;
const companies: string[] = [];

// Call once at the top of a test file.
export function useBilling(): void {
  beforeAll(() => requireConnector());
  beforeEach(() => {
    stripe = new FakeStripe().install();
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(() =>
    withOwnerDb(async (db) => {
      for (const table of ["stripe_events", "checkout_sessions", "company_plans"]) await db.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [companies]);
    }),
  );
}

export async function person(): Promise<{ browser: Browser; userId: string }> {
  const browser = new Browser();
  return { browser, userId: await signUp(browser, `billing-${crypto.randomUUID()}@example.com`) };
}
export async function company() {
  const admin = await person();
  const orgId = await createCompany(admin.userId, "Billing Test Company");
  companies.push(orgId);
  return { ...admin, orgId };
}
export const post = (browser: Browser, action: string, body: unknown) =>
  browser.send(`/billing/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export async function checkout(browser: Browser, companyId: string, plan = "pro"): Promise<string> {
  const response = await post(browser, "checkout", { companyId, plan });
  const { url, message } = (await response.json()) as { url?: string; message?: string };
  expect(response.status, message).toBe(200);
  return url!.split("/").at(-1)!; // the session's ID
}
// An admin pays, and Stripe tells us.
export async function buy(plan = "pro") {
  const who = await company();
  const sessionId = await checkout(who.browser, who.orgId, plan);
  const subscription = stripe.pay(sessionId);
  expect((await sendEvent({ type: "checkout.session.completed", object: { id: sessionId } })).status).toBe(200);
  return { ...who, sessionId, subscription };
}
export const planOf = (orgId: string): Promise<CompanyPlan> => forBilling(orgId, (db) => companyPlan(db, orgId));
export const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[]) => withOwnerDb(async (db) => (await db.query<T>(sql, params)).rows);
export const outcomes = async (orgId: string) =>
  (await rows<{ outcome: string }>("SELECT outcome FROM stripe_events WHERE org_id = $1 ORDER BY handled_at", [orgId])).map((r) => r.outcome);
export const later = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

