// Step 20, instruction 5: the billing can't be tricked. Six attacks that
// must pass before this step is done:
//
//   npm run test:billing
//
//   1. the wrong person      a member tries to upgrade the company
//   2. the wrong company     a webhook for A's checkout names B in its metadata
//   3. a repeated event      Stripe delivers the same event twice
//   4. a late event          an older event arrives after a newer one
//   5. a race                twenty calls at once, with five left
//   6. a cancellation        while a report or an import is still being worked on:
//                            test/billing-cancellation.test.ts
//
// Everything goes through the real Worker and your step-20-dev branch: the
// sign-in, the page, the tools and the signed webhook. Only Stripe itself is pretend (test/helpers/stripe.ts).

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { takeUsage } from "../src/billing/gate";
import { buy, checkout, company, later, outcomes, person, planOf, post, rows, stripe, useBilling } from "./helpers/billing";
import { addMember, type Connection, connectBrowser } from "./helpers/oauth";
import { sendEvent } from "./helpers/stripe";
import { type Rpc, rpc } from "./helpers/tasks";

useBilling();

const tool = (who: Connection, name: string, args: Record<string, unknown> = {}, options: { tasks?: boolean } = {}) =>
  rpc(who.accessToken, "tools/call", { name, arguments: args }, { tasks: false, ...options });
const textOf = (answer: Rpc) => ((answer.result?.content ?? []) as { text?: string }[]).map((c) => c.text ?? "").join(" ");
const outcomeOf = (answer: Rpc) => (answer.result?._meta as Record<string, unknown> | undefined)?.["com.stockroom/outcome"];

describe("1. a member who isn't an admin tries to upgrade the company", { timeout: 60_000 }, () => {
  it("is refused at every door, and so is an admin demoted a moment ago", async () => {
    const { browser: adminBrowser, userId: adminId, orgId } = await company();
    const member = await person();
    await addMember(orgId, member.userId, "member");
    const connection = await connectBrowser(member.browser, member.userId, orgId);

    // The tool in the chat, the page's button, Stripe's portal, and an admin's own link.
    const asked = await tool(connection, "upgrade_plan", { plan: "pro" });
    expect(asked.result?.isError).toBe(true);
    expect(textOf(asked)).toContain("only company admins can change the company's plan");
    expect((await post(member.browser, "checkout", { companyId: orgId, plan: "pro" })).status).toBe(403);
    expect((await post(member.browser, "portal", { companyId: orgId })).status).toBe(403);
    const admin = await connectBrowser(adminBrowser, adminId, orgId);
    const { link } = (await tool(admin, "upgrade_plan", { plan: "pro" })).result!.structuredContent as { link: string };
    expect((await member.browser.send(new URL(link).pathname)).status).toBe(404);

    // The role is read on every request, so a page left open is no way in.
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(orgId, adminId).run();
    expect((await post(adminBrowser, "checkout", { companyId: orgId, plan: "pro" })).status).toBe(403);
    expect((await adminBrowser.send(new URL(link).pathname)).status).toBe(404);

    expect(stripe.requests).toEqual([]); // Stripe was never even asked
    expect((await planOf(orgId)).planId).toBe("free");
  });
});

describe("2. a webhook for company A's checkout names company B", { timeout: 60_000 }, () => {
  it("changes A's plan and never B's, wherever B's ID is written", async () => {
    const a = await company();
    const b = await company();
    const sessionId = await checkout(a.browser, a.orgId, "team");
    const subscription = stripe.pay(sessionId);
    const naming = { org_id: b.orgId, orgId: b.orgId, company: b.orgId, user_id: b.userId };
    stripe.sessions.get(sessionId)!.metadata = naming; // on Stripe's own copy too
    const object = { id: sessionId, metadata: naming, client_reference_id: b.orgId, customer_details: { name: b.orgId } };

    expect((await sendEvent({ type: "checkout.session.completed", object })).status).toBe(200);
    expect((await planOf(a.orgId)).planId).toBe("team");
    // A later event, about the subscription, names B as well.
    await sendEvent({ type: "customer.subscription.updated", object: { id: subscription.id, metadata: naming }, created: later(5) });

    for (const table of ["company_plans", "stripe_events", "checkout_sessions"]) {
      expect(await rows(`SELECT 1 FROM ${table} WHERE org_id = $1`, [b.orgId]), table).toEqual([]);
    }
  });
});

describe("3. the same event is delivered twice", { timeout: 60_000 }, () => {
  it("changes the plan once, at the same moment or later", async () => {
    const { orgId, subscription } = await buy("pro");
    const { version } = await planOf(orgId);
    subscription.product = "stockroom_team";
    const event = { type: "customer.subscription.updated", object: { id: subscription.id }, id: `evt_${crypto.randomUUID()}`, created: later(5) };

    const answers = await Promise.all([sendEvent(event), sendEvent(event)]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(await planOf(orgId)).toMatchObject({ planId: "team", version: version + 1 });

    subscription.product = "stockroom_pro"; // whatever Stripe would answer now
    expect((await sendEvent(event)).status).toBe(200);
    expect(await planOf(orgId)).toMatchObject({ planId: "team", version: version + 1 });
    expect(await rows("SELECT outcome FROM stripe_events WHERE org_id = $1 AND event_id = $2", [orgId, event.id])).toEqual([{ outcome: "applied" }]);
  });
});

describe("4. an older event arrives after a newer one", { timeout: 60_000 }, () => {
  it("doesn't undo the newer one", async () => {
    const { orgId, subscription } = await buy("pro");
    subscription.status = "canceled";
    await sendEvent({ type: "customer.subscription.deleted", object: { id: subscription.id }, created: later(120) });
    expect((await planOf(orgId)).planId).toBe("free");

    // Written while the plan was still paid for, delivered only now. Even if
    // Stripe answered "active" as well, it may not bring the plan back.
    subscription.status = "active";
    expect((await sendEvent({ type: "customer.subscription.updated", object: { id: subscription.id }, created: later(60) })).status).toBe(200);
    expect(await planOf(orgId)).toMatchObject({ planId: "free", status: "canceled" });
    expect(await outcomes(orgId)).toEqual(["applied", "applied", "older"]);
  });
});

describe("5. twenty tool calls at once", { timeout: 60_000 }, () => {
  it("can't go past the limit: with five left, exactly five run", async () => {
    const { browser, userId, orgId } = await company();
    const first = await connectBrowser(browser, userId, orgId);
    const colleague = await person();
    await addMember(orgId, colleague.userId, "member");
    const second = await connectBrowser(colleague.browser, colleague.userId, orgId);
    expect((await takeUsage({ orgId }, { tool_calls: 195 })).ok).toBe(true);

    // Two people, two apps, one company.
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => tool(i % 2 ? first : second, "list_my_companies")));
    expect(answers.filter((answer) => answer.result?.isError !== true)).toHaveLength(5);
    expect(answers.filter((answer) => outcomeOf(answer) === "plan_limit")).toHaveLength(15);
    const { usage } = (await tool(first, "get_my_plan")).result!.structuredContent as { usage: { used: number; limit: number }[] };
    expect(usage[0]).toMatchObject({ used: 200, limit: 200 });
  });
});
