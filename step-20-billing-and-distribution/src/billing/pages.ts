// The plans page (step 20): the one place a company's admin pays, changes or
// cancels. It is a web page on purpose. No payment, and no payment form, is
// ever shown in the chat or in a widget (book lessons 17.9 and 20.15).
//
//   GET  /plans             the price list, for anyone. For a signed-in admin,
//                           also each of their companies' plans, with buttons
//   GET  /billing/checkout/<id>  where upgrade_plan's link opens: one plan, one
//                           company, one button, only for the admin who asked
//   POST /billing/checkout  makes a Stripe Checkout session and answers with its address
//   POST /billing/portal    the same for Stripe's customer portal
//
// Card details are typed on Stripe's own pages and never reach this server.

import { env } from "cloudflare:workers";
import { z } from "zod";
import { getAuth } from "../auth/auth";
import { type Company, listCompanies } from "../auth/companies";
import { escapeHtml, page } from "../auth/pages";
import { DatabaseError } from "../db/client";
import { errorForLog } from "../security/log";
import { userState } from "../state/user-state-client";
import { loadMembership } from "../tenant/context";
import { TENANT_ID } from "../tenant/names";
import { openPortal, startCheckout } from "./checkout";
import { isPaid, type Plan, PRICE_LIST } from "./plans";
import { type CompanyPlan, companyPlan, forBilling, upgradeRequest } from "./store";
import { BillingError } from "./stripe";

const number = (n: number) => n.toLocaleString("en-US");
const price = (plan: Plan) => (plan.priceCents === 0 ? "$0" : `$${plan.priceCents / 100} a month`);

export async function plansPage(request: Request): Promise<Response> {
  const session = await getAuth().api.getSession({ headers: request.headers });
  const list = PRICE_LIST.map(
    (plan) => `<li><strong>${escapeHtml(plan.name)}</strong>, ${price(plan)}: ${number(plan.toolCalls)} tool calls,
      ${number(plan.reportMonths)} report months and ${number(plan.importRows)} imported rows a month</li>`,
  ).join("");

  // Stripe sends people back here. That says nothing about whether they paid:
  // only the webhook changes a plan.
  const back = new URL(request.url).searchParams.get("checkout");
  const notice =
    back === "done"
      ? `<p class="warning">If you paid, the plan changes as soon as Stripe confirms it, usually within a minute. Reload this page to see it.</p>`
      : back === "cancelled"
        ? `<p class="warning">Nothing was paid, and nothing has changed.</p>`
        : "";

  const companies = session === null ? "" : await companySections(session.user.id, session.user.email);
  return page(
    "Stockroom plans",
    `<h1>Stockroom plans</h1>
     ${notice}
     <ul>${list}</ul>
     <p class="muted">Each plan is for one company, shared by everyone in it. A report uses one report month for each month it covers.
        Prices are in US dollars. You pay on Stripe's own page.</p>
     <hr>
     ${session === null ? `<p><a href="/sign-in?return_to=/plans">Sign in</a> as a company admin to change your plan.</p>` : companies}
     <p class="error" id="error" role="alert"></p>`,
    PLANS_SCRIPT,
  );
}

async function companySections(userId: string, email: string): Promise<string> {
  const companies = await listCompanies(env.AUTH_DB, userId);
  const sections = await Promise.all(
    companies.map(async (company) => {
      if (company.role !== "admin") {
        return `<section><h2>${escapeHtml(company.name)}</h2><p>Only this company's admins can see and change its plan.</p></section>`;
      }
      return companySection(company, await forBilling(company.id, (db) => companyPlan(db, company.id)));
    }),
  );
  return `<p class="muted">Signed in as ${escapeHtml(email)}.</p>${sections.join("<hr>")}`;
}

function companySection(company: Company, current: CompanyPlan): string {
  const plan = PRICE_LIST.find((p) => p.id === current.planId) ?? PRICE_LIST[0];
  const id = escapeHtml(company.id);
  const paying = current.subscriptionId !== null && isPaid(current.status);
  const until = current.currentPeriodEnd === null ? "the end of the paid month" : current.currentPeriodEnd.toISOString().slice(0, 10);
  const notes = [
    ...(paying && current.cancelAtPeriodEnd ? [`Cancelled: ${plan.name} stays until ${until}, then the company moves to Free.`] : []),
    ...(current.status === "past_due" ? ["The last payment failed. Update the card under Manage billing to keep the plan."] : []),
  ];
  const upgrades = paying
    ? ""
    : PRICE_LIST.filter((p) => p.productId !== null)
        .map((p) => `<form data-action="checkout" data-company="${id}" data-plan="${escapeHtml(p.id)}"><button type="submit">Choose ${escapeHtml(p.name)}, ${price(p)}</button></form>`)
        .join("");
  const manage =
    current.customerId === null
      ? ""
      : `<form data-action="portal" data-company="${id}"><button type="submit" class="secondary">Manage billing</button></form>`;
  return `<section><h2>${escapeHtml(company.name)}</h2>
    <p>Current plan: <strong>${escapeHtml(plan.name)}</strong>.</p>
    ${notes.map((note) => `<p class="warning">${escapeHtml(note)}</p>`).join("")}
    ${upgrades}${manage}</section>`;
}

// The page upgrade_plan sends an admin to. Not Stripe's own address, for the
// reasons in the MCP spec: whoever opens the link must be the person who asked
// (it could be forwarded, or be somebody's trap), and a link must not already
// be signed in to anything. So this page checks the browser's own sign-in, that
// it is the same person, and that they are an admin of the company right now.
// Opening it changes nothing; the button goes on to Stripe.
export async function upgradePage(request: Request, requestId: string): Promise<Response> {
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) {
    return page(
      "Change your plan",
      `<h1>Change your plan</h1>
       <p>Sign in with the same account you use in Claude or ChatGPT.</p>
       <p><a href="/sign-in?return_to=${encodeURIComponent(`/billing/checkout/${requestId}`)}">Sign in</a></p>`,
      "",
      401,
    );
  }
  const userId = session.user.id;
  for (const company of await listCompanies(env.AUTH_DB, userId)) {
    if (company.role !== "admin") continue;
    const planId = await forBilling(company.id, (db) => upgradeRequest(db, company.id, requestId, userId));
    const plan = PRICE_LIST.find((p) => p.id === planId);
    if (plan === undefined) continue;
    return page(
      "Change your plan",
      `<h1>${escapeHtml(plan.name)} for ${escapeHtml(company.name)}</h1>
       <p><strong>${price(plan)}</strong>: ${number(plan.toolCalls)} tool calls, ${number(plan.reportMonths)} report months and
          ${number(plan.importRows)} imported rows a month, for everyone in the company.</p>
       <p class="muted">Signed in as ${escapeHtml(session.user.email)}. You pay on Stripe's own page, and the plan changes once Stripe confirms it.</p>
       <form data-action="checkout" data-company="${escapeHtml(company.id)}" data-plan="${escapeHtml(plan.id)}"><button type="submit">Continue to Stripe</button></form>
       <p><a href="/plans">See all plans</a></p>
       <p class="error" id="error" role="alert"></p>`,
      PLANS_SCRIPT,
    );
  }
  // One answer for every reason, so a link tells a stranger nothing.
  return page(
    "Link not valid",
    `<h1>This link isn't valid</h1>
     <p>It works for an hour, and only for the company admin who asked for it. You're signed in as
        <strong>${escapeHtml(session.user.email)}</strong>.</p>
     <p><a href="/plans">See the plans</a></p>`,
    "",
    404,
  );
}

// Asks our own server for Stripe's address, then goes there.
const PLANS_SCRIPT = `
  for (const form of document.querySelectorAll("form[data-action]")) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const error = document.getElementById("error");
      const button = form.querySelector("button");
      error.textContent = "";
      button.disabled = true;
      try {
        const res = await fetch("/billing/" + form.dataset.action, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ companyId: form.dataset.company, plan: form.dataset.plan }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || "Something went wrong (HTTP " + res.status + ")");
        location.href = data.url;
      } catch (e) {
        error.textContent = e.message;
        button.disabled = false;
      }
    });
  }
`;

const bodySchema = z.object({
  companyId: z.string().regex(TENANT_ID),
  plan: z.enum(["pro", "team"]).optional(),
});

export async function billingAction(request: Request, action: string): Promise<Response> {
  // Same-origin JSON only, as on /sso-setup: no other site can make an
  // admin's browser start a payment.
  const { origin } = new URL(env.BETTER_AUTH_URL);
  if (request.headers.get("origin") !== origin) return fail(403, "Cross-site request refused.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) return fail(415, "Send JSON.");

  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) return fail(401, "Your sign-in has expired. Reload the page and sign in again.");
  const userId = session.user.id;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, "Choose one of the plans on the page.");
  const { companyId, plan } = parsed.data;

  // The page names which of the person's companies it is for. It counts only
  // if they are an admin of it, read from the database now.
  const membership = await loadMembership(env.AUTH_DB, companyId, userId);
  if (membership?.role !== "admin") return fail(403, "Only an admin of this company can change its plan.");

  // The same limit as every other change (step 11): 20 a minute.
  const token = await userState({ orgId: companyId, userId }).takeWriteToken();
  if (!token.ok) return fail(429, `Too many tries. Try again in ${token.retryAfterSeconds} seconds.`);

  try {
    if (action === "portal") return Response.json({ url: await openPortal(companyId, origin) });
    if (plan === undefined) return fail(400, "Choose one of the plans on the page.");
    const url = await startCheckout(companyId, userId, plan, origin);
    console.log({ event: "billing.checkout_started", orgId: companyId, userId, plan });
    return Response.json({ url });
  } catch (error) {
    // Our own words are safe to show. Stripe's may quote the request, so an
    // error of theirs is only named, in the log.
    if (error instanceof BillingError) return fail(409, error.message);
    console.error({ event: "billing.action_failed", action, orgId: companyId, ...errorForLog(error) });
    if (error instanceof DatabaseError) return fail(503, error.message);
    return fail(502, "Stripe didn't answer. Nothing was charged. Try again in a moment.");
  }
}

function fail(status: number, message: string): Response {
  return Response.json({ message }, { status });
}
