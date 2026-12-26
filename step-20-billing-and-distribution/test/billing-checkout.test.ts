// Step 20, instruction 3: the price list, the plans page and starting a checkout, through the real Worker and your
// step-20-dev branch. Stripe itself is pretend (test/helpers/stripe.ts).

import { describe, expect, it } from "vitest";
import { PRICE_LIST } from "../src/billing/plans";
import { forBilling, listPlans } from "../src/billing/store";
import { buy, checkout, company, person, planOf, post, rows, stripe, useBilling } from "./helpers/billing";
import { addMember, Browser, call } from "./helpers/oauth";
import { sign } from "./helpers/stripe";

useBilling();

describe("the price list", () => {
  it("is the same on the page as in Neon, which is what the server enforces", async () => {
    expect(await forBilling("test_price_list", listPlans)).toEqual(PRICE_LIST);
  });

  it("is public, and shows no way to pay without signing in", async () => {
    const response = await call("/plans");
    const html = await response.text();
    expect(response.status).toBe(200);
    for (const plan of PRICE_LIST) expect(html).toContain(plan.name);
    expect(html).toContain("/sign-in?return_to=/plans");
    expect(html).not.toContain("<form");
  });
});

describe("starting a checkout", () => {
  it("records Stripe's session against the admin's company before handing out the address", async () => {
    const { browser, userId, orgId } = await company();
    const sessionId = await checkout(browser, orgId);
    const saved = await rows("SELECT org_id, user_id, plan_id, session_id, status FROM checkout_sessions WHERE session_id = $1", [sessionId]);
    expect(saved).toEqual([{ org_id: orgId, user_id: userId, plan_id: "pro", session_id: sessionId, status: "open" }]);
    const created = stripe.requests.find((r) => r.method === "POST" && r.path === "/checkout/sessions")!;
    expect(created.body.get("mode")).toBe("subscription");
    expect(created.body.get("line_items[0][price]")).toBe("price_pro");
    // Nothing about the person or the company is sent along.
    expect(created.body.toString()).not.toMatch(new RegExp(`metadata|email|${orgId}|${userId}`));
    expect((await planOf(orgId)).planId).toBe("free"); // nothing is paid yet
  });

  it("is refused for a member, another company's admin, a signed-out browser and another website", async () => {
    const { browser, orgId } = await company();
    const member = await person();
    await addMember(orgId, member.userId, "member");
    const outsider = await company();
    expect((await post(member.browser, "checkout", { companyId: orgId, plan: "pro" })).status).toBe(403);
    expect((await post(member.browser, "portal", { companyId: orgId })).status).toBe(403);
    expect((await post(outsider.browser, "checkout", { companyId: orgId, plan: "pro" })).status).toBe(403);
    expect((await post(new Browser(), "checkout", { companyId: orgId, plan: "pro" })).status).toBe(401);
    const cookie = [...browser.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const foreign = await call("/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example", cookie },
      body: JSON.stringify({ companyId: orgId, plan: "pro" }),
    });
    expect(foreign.status).toBe(403);
    expect(stripe.requests).toEqual([]);
    expect(await rows("SELECT 1 FROM checkout_sessions WHERE org_id = $1", [orgId])).toEqual([]);
  });

  it("refuses a plan that isn't for sale", async () => {
    const { browser, orgId } = await company();
    for (const plan of ["free", "gold"]) expect((await post(browser, "checkout", { companyId: orgId, plan })).status).toBe(400);
  });

  it("gives two admins who click at once the same checkout, so a company can't buy twice", async () => {
    const first = await company();
    const second = await person();
    await addMember(first.orgId, second.userId, "admin");
    const [a, b] = await Promise.all([checkout(first.browser, first.orgId), checkout(second.browser, first.orgId)]);
    expect(a).toBe(b);
    expect(stripe.sessions.size).toBe(1);
  });

  it("closes the open checkout at Stripe when the admin picks another plan", async () => {
    const { browser, orgId } = await company();
    const pro = await checkout(browser, orgId, "pro");
    const team = await checkout(browser, orgId, "team");
    expect(team).not.toBe(pro);
    expect(stripe.sessions.get(pro)!.status).toBe("expired");
    expect(stripe.sessions.get(team)!.status).toBe("open");
  });

  it("starts nothing new once the open checkout has been paid, even before Stripe tells us", async () => {
    const { browser, orgId } = await company();
    stripe.pay(await checkout(browser, orgId));
    const response = await post(browser, "checkout", { companyId: orgId, plan: "team" });
    expect(response.status).toBe(409);
    expect(stripe.sessions.size).toBe(1);
  });

  it("sends a company that already pays to Stripe's portal instead", async () => {
    const { browser, orgId, subscription } = await buy();
    const again = await post(browser, "checkout", { companyId: orgId, plan: "team" });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { message: string }).message).toContain("already has a paid plan");
    const portal = await post(browser, "portal", { companyId: orgId });
    expect(await portal.json()).toEqual({ url: `https://billing.stripe.com/p/${subscription.customer}` });
  });

  it("can be tried again after Stripe fails", async () => {
    const { browser, orgId } = await company();
    stripe.failing = true;
    const failed = await post(browser, "checkout", { companyId: orgId, plan: "pro" });
    expect(failed.status).toBe(502);
    stripe.failing = false;
    await checkout(browser, orgId);
  });
});

describe("the plans page", () => {
  it("offers an admin the paid plans, and a member no buttons", async () => {
    const { browser, orgId } = await company();
    const member = await person();
    await addMember(orgId, member.userId, "member");
    const adminHtml = await (await browser.send("/plans", { headers: { accept: "text/html" } })).text();
    expect(adminHtml).toContain(`data-company="${orgId}" data-plan="team"`);
    const memberHtml = await (await member.browser.send("/plans", { headers: { accept: "text/html" } })).text();
    expect(memberHtml).not.toContain(`data-company="${orgId}"`);
  });
});
