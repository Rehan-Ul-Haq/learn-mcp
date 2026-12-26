// Step 20, instruction 4: asking to upgrade in the chat. The tool only ever
// sends the person to a page; the plan changes when Stripe's webhook says so.

import { describe, expect, it } from "vitest";
import { buy, checkout, company, person, rows, stripe, useBilling } from "./helpers/billing";
import { addMember, BASE, type Browser, call, type Connection, connectBrowser } from "./helpers/oauth";
import { sendEvent } from "./helpers/stripe";
import { type Rpc, rpc } from "./helpers/tasks";

useBilling();

const upgrade = (who: Connection, extra: Record<string, unknown> = {}, options: { links?: boolean } = { links: true }, plan = "pro") =>
  rpc(who.accessToken, "tools/call", { name: "upgrade_plan", arguments: { plan }, ...extra }, { tasks: false, ...options });
const connected = async () => {
  const who = await company();
  return { ...who, connection: await connectBrowser(who.browser, who.userId, who.orgId) };
};
const textOf = (answer: Rpc) => ((answer.result?.content ?? []) as { text?: string }[]).map((c) => c.text ?? "").join(" ");
const planNow = async (who: Connection) =>
  (await rpc(who.accessToken, "tools/call", { name: "get_my_plan", arguments: {} }, { tasks: false })).result!.structuredContent as { plan: string; usage: { limit: number }[] };
const opened = { open: { action: "accept" } };
const get = (browser: Browser, path: string) => browser.send(path, { headers: { accept: "text/html" } });

describe("upgrade_plan", { timeout: 60_000 }, () => {
  it("opens our page by URL-mode elicitation, and says upgraded only after Stripe's webhook", async () => {
    const { connection, browser, orgId } = await connected();
    const asked = await upgrade(connection);
    expect(asked.result?.resultType, JSON.stringify(asked)).toBe("input_required");
    const { method, params } = (asked.result?.inputRequests as Record<string, { method: string; params: Record<string, string> }>).open;
    expect(method).toBe("elicitation/create");
    expect(params.mode).toBe("url");
    expect(params.requestedSchema).toBeUndefined(); // never a form
    expect(params.url).toMatch(new RegExp(`^${BASE}/billing/checkout/[0-9a-f-]{36}$`));

    // The page: this plan, this company, one button on to Stripe. Opening it changes nothing.
    const html = await (await get(browser, new URL(params.url).pathname)).text();
    expect(html).toContain(`data-company="${orgId}" data-plan="pro"`);
    expect(stripe.requests).toEqual([]);

    // "Accept" means the page was opened, not that anything was paid.
    const requestState = asked.result?.requestState;
    const waiting = await upgrade(connection, { inputResponses: opened, requestState });
    expect(waiting.result?.structuredContent).toMatchObject({ status: "waiting_for_payment", plan: "Free" });

    const sessionId = await checkout(browser, orgId);
    stripe.pay(sessionId);
    expect((await planNow(connection)).plan).toBe("Free"); // paid, but Stripe hasn't told us
    await sendEvent({ type: "checkout.session.completed", object: { id: sessionId } });
    const now = await planNow(connection);
    expect(now).toMatchObject({ plan: "Pro" });
    expect(now.usage[0].limit).toBe(3000); // the new limits hold at once
    const done = await upgrade(connection, { inputResponses: opened, requestState });
    expect(done.result?.structuredContent).toMatchObject({ status: "upgraded", plan: "Pro" });
  });

  it("gives an app without URL elicitation the same page as a plain link", async () => {
    const { connection } = await connected();
    const answer = await upgrade(connection, {}, {});
    const { status, link } = answer.result?.structuredContent as { status: string; link: string };
    expect(status).toBe("pay_at_link");
    expect(link).toMatch(/\/billing\/checkout\/[0-9a-f-]{36}$/);
    expect(textOf(answer)).toContain(link);
  });

  it("changes nothing when the person doesn't open the page", async () => {
    const { connection } = await connected();
    const asked = await upgrade(connection);
    const answer = await upgrade(connection, { inputResponses: { open: { action: "decline" } }, requestState: asked.result?.requestState });
    expect(answer.result?.structuredContent).toMatchObject({ status: "not_opened", plan: "Free", link: null });
  });

  it("refuses a member, and a sealed state from another person or for another plan", async () => {
    const { connection, orgId } = await connected();
    const member = await person();
    await addMember(orgId, member.userId, "member");
    const memberConnection = await connectBrowser(member.browser, member.userId, orgId);
    expect(textOf(await upgrade(memberConnection))).toContain("only company admins can change the company's plan");

    const requestState = (await upgrade(connection)).result?.requestState;
    const second = await person();
    await addMember(orgId, second.userId, "admin");
    const secondConnection = await connectBrowser(second.browser, second.userId, orgId);
    expect(textOf(await upgrade(secondConnection, { inputResponses: opened, requestState }))).toContain("issued for a different request");
    expect(textOf(await upgrade(connection, { inputResponses: opened, requestState }, { links: true }, "team"))).toContain("issued for a different request");
  });

  it("sends a company that already pays to manage its plan, not to pay twice", async () => {
    const { browser, userId, orgId } = await buy("pro");
    const connection = await connectBrowser(browser, userId, orgId);
    expect((await upgrade(connection, {}, { links: true }, "team")).result?.structuredContent).toMatchObject({ status: "manage_at_link", plan: "Pro", link: `${BASE}/plans` });
  });
});

describe("the page its link opens", { timeout: 60_000 }, () => {
  it("works only for the admin who asked, only while they are one, and only for an hour", async () => {
    const { connection, browser, orgId, userId } = await connected();
    const { link } = (await upgrade(connection, {}, {})).result?.structuredContent as { link: string };
    const path = new URL(link).pathname;
    expect((await get(browser, path)).status).toBe(200);
    expect((await call(path)).status).toBe(401); // nobody signed in

    const second = await person(); // an admin of the same company, but not the one who asked
    await addMember(orgId, second.userId, "admin");
    expect((await get(second.browser, path)).status).toBe(404);
    const outsider = await company();
    expect((await get(outsider.browser, path)).status).toBe(404);

    await rows("UPDATE checkout_sessions SET expires_at = now() - interval '1 minute' WHERE org_id = $1 AND user_id = $2", [orgId, userId]);
    expect((await get(browser, path)).status).toBe(404);
  });
});
