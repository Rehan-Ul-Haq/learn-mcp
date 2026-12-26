# Step 20 plan: three plans, a check on every call, payment outside the chat

## Context

Stockroom needs revenue, and limits that protect its costs. Today any signed-in company can use the server without limit. This plan covers step 20's instruction 2 (design); instructions 3 to 5 build it.

The rules from the book:

- **Lesson 17.9:** check the customer's plan on the server, on every call, after the token check. Take payment on a web page outside the AI. Answer a company that can't continue with a short tool error and one link to the plans page.
- **Lesson 20.15:** a screen's calls get the same check as the model's. A screen shows the message and the link, never a checkout.

## The three plans

Per company, per calendar month. Usage resets on the 1st, in the server's existing business time zone (`TIME_ZONE` in `src/sales/place-order.ts`).

| | Free | Pro | Team |
|---|---|---|---|
| **Price a month** | $0 | $29 | $99 |
| **Tool calls** | 200 | 3,000 | 15,000 |
| **Report months** (a 12-month report uses 12) | 12 | 60 | 240 |
| **Imported rows** | 100 | 2,000 | 20,000 |

All tools are in every plan; only the amounts differ. The per-minute rate limits from step 16 stay as they are.

### Do they cover the costs?

Neon's compute is the cost that matters. It bills while awake and stays awake 5 minutes after the last query, so the dearest call is a lone one that wakes the database: 5 min x 0.25 CU x $0.106 = **$0.0022**. Always on for a whole month, the smallest compute costs **$19.35**, and that is the most it can cost. Cloudflare's share of a call (requests, Durable Object, queue, embeddings) is a tiny fraction of a cent.

| | Free | Pro | Team |
|---|---|---|---|
| Worst Neon cost if every call wakes the database | $0.44 | $6.63 | $19.35 (always on) |
| Left after Stripe's fees (US card: 2.9% + $0.30, + 0.7% Billing) | $0 | $27.66 | $95.14 |

- **Break-even is one Pro customer.** Workers Paid ($5), an always-on shared database ($19.35) and about 2 GB of storage ($0.70) come to about $25 a month.
- **A company with its own database** (Omar's) can add up to another $19.35 plus storage, so sell that only with Team. It stays a manual setup: paying never moves a company's data.
- **On today's free accounts:** Neon Free gives 100 CU-hours per project. The hourly events job uses about 15 of them, which leaves about 4,000 wake-ups a month in the shared project.
- **What this assumes:** Neon's maximum compute is capped at 0.25 CU on the production branches. At 1 CU every Neon figure is four times higher. The caps are estimates, to check against Neon's real usage after a month.

## How every call is checked

```text
token -> membership -> scope -> rate limit -> PLAN AND USAGE -> the tool
                                              one call to the company's Durable Object
```

1. **One place.** The check goes in `instrumentTools` (`src/security/instrument.ts`), which already wraps every tool, so a tool added later is covered automatically. Widget calls take the same path.
2. **Events count too.** `events/poll`, `events/subscribe` and `events/unsubscribe` are metered in `guardMethod` (`src/security/methods.ts`): regular polling would keep the database awake.
3. **Always available, not counted:** `get_my_plan`, `upgrade_plan`, `whoami`, `get_report_status`, `get_import_status` and `tasks/*`. A company at its limit must still see its plan, pay, and follow work it already started. The rate limit still covers them.
4. **Counted before the tool runs.** The call is given back if it only asked for a confirmation, hit the rate limit, or failed on our side.
5. **Large actions** also reserve report months or rows just before they start, and give them back if the start fails.
6. **Confirmation:** an action that uses 20% or more of a monthly limit asks first, with `confirmAction` (`src/security/confirm.ts`), and states the share: "This uses 12 of your 60 report months." A report is asked about once, not twice.
7. **At the limit**, the tool returns a recoverable error, for example: "Your company has used its 200 tool calls for December on the Free plan. It resets on 1 January. An admin can upgrade at <link>/plans." The link comes from one function, so instruction 6 can switch it off for a ChatGPT listing.

### Background work

Imports and reports carry the plan they started on. At each existing run-time check (`handleOrder` in `src/imports/consumer.ts`, the steps in `src/reports/workflow.ts`), beside the membership check, the handler reads the company's plan from Neon. If it is now a lower plan, the work stops and records why. Rows already saved stay saved.

## Where things are kept

| What | Where | Why |
|---|---|---|
| Plans, each company's plan, checkout sessions, processed Stripe events | Neon, shared database, migration `0018_billing.sql` | Neon is the source of truth |
| This month's usage, plus a copy of the plan | A new `CompanyUsage` Durable Object named `org:<orgId>` | It handles one request at a time, so twenty calls at once can't pass the limit |

- **The plan copy.** The webhook saves to Neon, then updates the object. The object also refuses a copy older than 10 minutes, so the Worker re-reads Neon. A version number stops an old copy replacing a newer one. The object itself never calls Neon.
- **Billing for every company is in the shared database**, even for a company with its own. It is Stockroom's record about its customer, not the customer's sales data. It goes through `forTenant` with `SHARED_DATABASE`, under forced row-level security.
- **`plans` has no `org_id`**, because it is the same price list for everyone. The connector may only read it. `test/role-check.test.ts` forbids access to any such table today, so it gets one named exception.

## How payment happens outside the chat

```text
upgrade_plan (admins only) -> URL-mode elicitation -> our page, signed in -> Stripe Checkout
                                                                                 |
get_my_plan <- Durable Object <- Neon <- webhook: signature checked <------------+
```

1. **`upgrade_plan`** takes only the plan's name. It refuses non-admins and saves a checkout request for this company and user.
2. **The link opens our own page**, `/billing/checkout/<request id>`, not Stripe directly. The MCP spec says the person who opens the link must be the one who started it, and the link must not be pre-authenticated. The page checks the browser sign-in, the same user, and that they are an admin now.
3. **The page's button** creates the Stripe Checkout session, records its ID against the company, and sends the browser to Stripe. Card details never reach the chat or this server.
4. **Apps without URL elicitation** get the same page as a plain link. `/plans` is the public price page that limit messages link to.
5. **Only the webhook changes the plan.** Coming back from Stripe, or accepting the elicitation, changes nothing.
6. **One subscription per company.** An open checkout is reused. A company that already pays changes or cancels in Stripe's customer portal, opened from `/plans`.

### The webhook, `POST /stripe/webhook`

- Verify the signature on the raw body first. Refuse live-mode events and live keys.
- Find the company from the recorded session or subscription ID, through one narrow database function that returns only the company ID. Never from metadata. Then use `forTenant`.
- Save the event ID in the same transaction as the plan change, so a repeat changes nothing and a failure can be retried. A repeat still refreshes the Durable Object, in case that part failed the first time.
- Ignore an event older than the last one applied. Stripe warns that event times can tie, so the handler also fetches the subscription's current state from Stripe and applies that.
- `active`, `trialing` and `past_due` keep the plan (Stripe is still retrying the card). `unpaid` and `canceled` go to Free. Cancelling at the period's end keeps the plan until then. A downgrade deletes no data.

## Files

| Area | Files |
|---|---|
| New | `db/migrations/0018_billing.sql`; `src/billing/` (`plans.ts`, `store.ts`, `gate.ts`, `stripe.ts`, `webhook.ts`, `pages.ts`); `src/db/billing-lookup.ts`; `src/state/company-usage.ts` and `company-usage-client.ts`; `src/tools/get-my-plan.ts` and `upgrade-plan.ts`; a `plan` widget; `scripts/stripe-setup.ts` |
| Changed | `src/security/instrument.ts`, `methods.ts`, `outcome.ts` (a new `plan_limit` outcome, also in the audit table if it lists them); `src/tenant/names.ts`; `src/imports/`, `src/reports/`, their two starting tools; `src/index.ts` (routes, exported class); `src/server.ts`; `cloudflare.config.ts` (`COMPANY_USAGE`, two secrets) |
| Documents | `plan.md` (this design), `ARCHITECTURE.md`, `SECURITY.md`, `.dev.vars.example`, `CHANGELOG.md` |
| Reused | `forTenant`, `confirmAction`, `refuseUnlessAdmin`, `loadMembership`, `capBody`, the sign-in pattern in `src/auth/sso-setup.ts` |

One new package: `stripe` 23.4.0, pinned. It has no dependencies of its own.

## Order of work

1. **Architecture rules, in a commit of their own**, because `ARCHITECTURE.md` requires it. Rule 2c also allows `company-usage-client.ts`; a new rule 3e lets only `src/billing/stripe.ts` read the Stripe secrets. The check fails on a rule that matches nothing, so 3e arrives with an empty reader file.
2. **Instruction 3:** migration, Stripe products, pages, webhook.
3. **Instruction 4:** usage object, the check, the two tools, widget, confirmations, background checks.
4. **Instruction 5:** the billing attack tests, then the full suite.

## By hand (you)

- **Still waiting from the copy:** the fourth Cloudflare account and the Neon connection strings. The migration and the database tests need the Neon ones.
- **Stripe:** a free account in test mode. You paste its keys into `.dev.vars` and at the `cf workers secrets update` prompts, never in the chat.
- **Before charging real customers:** Stripe's country list doesn't include Pakistan. If your business is there, plan for another provider, such as Paddle or Lemon Squeezy. Test mode is all this step needs.

## Verification

- **Unit tests:** limits, month change, version order, messages, signature check.
- **Billing tests (instruction 5):**
  - a member who isn't an admin can't upgrade;
  - a session recorded for company A can't change B, even when its metadata names B;
  - the same event twice changes the plan once, and an older event doesn't undo a newer one;
  - twenty calls at once can't pass the limit;
  - a cancellation stops a queued import and report.
- **More tests:** every tool is metered or on the always-available list; one company's usage never changes another's; another user can't use someone's checkout link; two admins paying at once don't create two subscriptions.
- **Everything else:** typecheck, architecture and secrets checks, and the existing suites, including cross-tenant.
- **By hand after deploying (instruction 7):** in Claude and ChatGPT, reach the Free limit, upgrade with Stripe's test card, see Pro in `get_my_plan`, then cancel and see Free.
