// Step 20, instruction 3: Stripe's webhook, the only thing that changes a plan, through the real Worker and your
// step-20-dev branch. Stripe itself is pretend (test/helpers/stripe.ts).

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forBilling } from "../src/billing/store";
import { companyForCheckout } from "../src/db/billing-lookup";
import { withDb } from "../src/db/client";
import { buy, checkout, company, later, outcomes, planOf, rows, stripe, useBilling } from "./helpers/billing";
import { eventBody, postWebhook, sendEvent, sign } from "./helpers/stripe";

useBilling();

describe("the webhook's signature", () => {
  const object = { id: "cs_test_unknown" };
  it("refuses a missing, wrong, altered or old signature, and a live-mode event, before anything else happens", async () => {
    const body = eventBody({ type: "checkout.session.completed", object });
    const tries: [string, string, string | null][] = [
      ["missing", body, null],
      ["another secret", body, await sign(body, { secret: "whsec_somebody_else" })],
      ["altered body", body.replace("unknown", "changed"), await sign(body)],
      ["ten minutes old", body, await sign(body, { at: later(-600) })],
    ];
    for (const [what, sent, signature] of tries) {
      const response = await postWebhook(sent, signature);
      expect([what, response.status, await response.json()]).toEqual([what, 400, { error: "bad_signature" }]);
    }
    const live = eventBody({ type: "checkout.session.completed", object, livemode: true });
    expect((await postWebhook(live, await sign(live))).status).toBe(400);
    expect(stripe.requests).toEqual([]);
  });

  it("refuses an oversized body", async () => {
    expect((await postWebhook("x".repeat(300_000), "t=1,v1=00")).status).toBe(413);
  });
});

describe("the webhook", () => {
  it("moves the company that made the checkout to the plan it paid for", async () => {
    const { orgId, subscription } = await buy("team");
    expect(await planOf(orgId)).toMatchObject({ planId: "team", status: "active", subscriptionId: subscription.id, customerId: subscription.customer });
  });

  it("finds the company from our record, never from metadata", async () => {
    const a = await company();
    const b = await company();
    const sessionId = await checkout(a.browser, a.orgId);
    stripe.pay(sessionId);
    const metadata = { org_id: b.orgId, orgId: b.orgId, companyId: b.orgId };
    stripe.sessions.get(sessionId)!.metadata = metadata;
    await sendEvent({ type: "checkout.session.completed", object: { id: sessionId, metadata, client_reference_id: b.orgId } });
    expect((await planOf(a.orgId)).planId).toBe("pro");
    expect(await rows("SELECT 1 FROM company_plans WHERE org_id = $1", [b.orgId])).toEqual([]);
  });

  it("answers 200 and changes nothing for a session or subscription that isn't ours, or another type", async () => {
    for (const [type, id] of [["checkout.session.completed", "cs_test_nobody"], ["customer.subscription.updated", "sub_nobody"], ["invoice.paid", "in_1"]]) {
      expect((await sendEvent({ type, object: { id } })).status).toBe(200);
    }
  });

  it("handles an event once, also when Stripe sends it twice at the same moment", async () => {
    const { orgId, subscription } = await buy();
    const before = (await planOf(orgId)).version;
    subscription.product = "stockroom_team";
    const event = { type: "customer.subscription.updated", object: { id: subscription.id }, id: `evt_${crypto.randomUUID()}`, created: later(5) };
    const answers = await Promise.all([sendEvent(event), sendEvent(event)]);
    expect(answers.map((r) => r.status)).toEqual([200, 200]);
    await sendEvent(event);
    expect(await planOf(orgId)).toMatchObject({ planId: "team", version: before + 1 });
    expect(await outcomes(orgId)).toEqual(["applied", "applied"]);
  });

  it("ignores an event older than the change already applied", async () => {
    const { orgId, subscription } = await buy();
    subscription.status = "canceled";
    await sendEvent({ type: "customer.subscription.deleted", object: { id: subscription.id }, created: later(60) });
    expect((await planOf(orgId)).planId).toBe("free");
    // Even if Stripe answered with an old state, the older event may not bring the plan back.
    subscription.status = "active";
    await sendEvent({ type: "customer.subscription.updated", object: { id: subscription.id }, created: later(30) });
    expect(await planOf(orgId)).toMatchObject({ planId: "free", status: "canceled" });
    expect(await outcomes(orgId)).toEqual(["applied", "applied", "older"]);
  });

  it("keeps the plan while a cancelled month runs out or a card is retried, then moves to Free", async () => {
    const { orgId, subscription } = await buy();
    const tell = (seconds: number, type = "customer.subscription.updated") => sendEvent({ type, object: { id: subscription.id }, created: later(seconds) });
    subscription.cancel_at_period_end = true;
    await tell(1);
    expect(await planOf(orgId)).toMatchObject({ planId: "pro", cancelAtPeriodEnd: true });
    subscription.status = "past_due";
    await tell(2);
    expect(await planOf(orgId)).toMatchObject({ planId: "pro", status: "past_due" });
    subscription.status = "unpaid";
    await tell(3);
    expect((await planOf(orgId)).planId).toBe("free");
  });

  it("saves nothing when Stripe can't be asked, so Stripe's next try still works", async () => {
    const { orgId, subscription } = await buy();
    subscription.status = "canceled";
    const sessionId = [...stripe.sessions.keys()][0];
    const event = { type: "checkout.session.completed", object: { id: sessionId }, id: `evt_${crypto.randomUUID()}`, created: later(5) };
    stripe.failing = true;
    expect((await sendEvent(event)).status).toBe(500);
    expect((await planOf(orgId)).planId).toBe("pro");
    stripe.failing = false;
    expect((await sendEvent(event)).status).toBe(200);
    expect((await planOf(orgId)).planId).toBe("free");
  });

  it("frees the company to try again when a checkout expires unpaid", async () => {
    const { browser, orgId } = await company();
    const first = await checkout(browser, orgId);
    stripe.sessions.get(first)!.status = "expired";
    await sendEvent({ type: "checkout.session.expired", object: { id: first } });
    expect((await planOf(orgId)).planId).toBe("free");
    expect(await checkout(browser, orgId)).not.toBe(first);
  });
});

describe("the lookup without a company", () => {
  it("returns only the company's ID, while the tables stay hidden", async () => {
    const { browser, orgId } = await company();
    const sessionId = await checkout(browser, orgId);
    expect(await companyForCheckout(sessionId)).toBe(orgId);
    expect(await companyForCheckout("cs_test_nobody")).toBeNull();
    const seen = await withDb(env.HYPERDRIVE, async (db) =>
      Promise.all(["checkout_sessions", "company_plans", "stripe_events"].map(async (table) => (await db.query(`SELECT 1 FROM ${table}`)).rows.length)),
    );
    expect(seen).toEqual([0, 0, 0]);
  });

  it("one company never sees another's billing", async () => {
    const { orgId } = await buy();
    const other = await company();
    const seen = await forBilling(other.orgId, async (db) => (await db.query("SELECT 1 FROM company_plans WHERE org_id = $1", [orgId])).rows.length);
    expect(seen).toBe(0);
  });
});
