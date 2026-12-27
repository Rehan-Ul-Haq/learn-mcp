Live server: https://learn-mcp-step-20.mmrhaq.workers.dev/mcp
Route: FDE Hackathon
Hours: total 3
Defence video: not done (step 20 isn't a milestone)

# Step 20 notes: Billing and Distribution

## What I built and how to run it

I gave Stockroom a way to earn money. Every company is now on a plan, and the server checks that plan on every call. When a company reaches a limit, the app says what ran out, when it starts again and where to upgrade. Payment happens on Stripe's own page in the browser, never in the chat. Everything runs in Stripe's test mode, so no real money moves.

| | Free | Pro | Team |
| --- | --- | --- | --- |
| Price a month | $0 | $29 | $99 |
| Tool calls | 200 | 3,000 | 15,000 |
| Report months (a 12-month report uses 12) | 12 | 60 | 240 |
| Imported rows | 100 | 2,000 | 20,000 |

The limits are for the whole company, for one calendar month. The main pieces:

- **`get_my_plan`** shows the plan and what is left. It works even when a limit is reached.
- **`upgrade_plan`** lets an admin ask for a better plan in the chat. It opens a page in the browser and never takes a card.
- **`/plans`** is the web page where an admin chooses, changes or cancels a plan.
- **`/stripe/webhook`** is the only code that changes a company's plan.
- **[DISTRIBUTION.md](DISTRIBUTION.md)** has the checklist, privacy policy, terms and test account plan for Claude's and ChatGPT's directories. I haven't submitted to either one.

To run it:

```bash
cd step-20-billing-and-distribution
npm install
cp .dev.vars.example .dev.vars       # then fill in my own dev values, with a Stripe test key
npm run stripe:setup                 # makes the products and prices in my Stripe sandbox
npm run dev                          # local server, on my computer only
npm run typecheck
npm test                             # the whole suite, on my dev databases
npm run test:billing                 # only the billing tests
npm run check:architecture           # no code crosses the server's boundaries
npm run check:secrets                # no secret in any file git would commit
npm run db:migrate:all:production    # before a deploy that adds a migration
npm run deploy                       # production, because this step has no staging
npm run smoke                        # is it up, and does it ask for its own sign-in?
```

To try it, connect the live server in Claude or ChatGPT and ask "Which Stockroom plan are we on, and what have we used this month?". Two reports are enough to reach the Free limit: one for January to December 2026, then one for November 2026. To upgrade, use Stripe's test card `4242 4242 4242 4242`.

## My decisions

The full design is in [plan.md](plan.md).

- **All tools are in every plan.** Only the amounts differ, so nobody pays and then finds a tool missing.
- **The limits follow my costs.** Neon's computer costs the most, because one lone call wakes it for five minutes. One Pro customer covers the fixed costs.
- **The count is in one Durable Object per company.** It handles one request at a time, so twenty calls at once can't pass the limit.
- **Neon has the real plan.** The Durable Object only keeps a copy, and the webhook refreshes it.
- **Coming back from Stripe changes nothing.** Anyone can open that page. The plan changes only when Stripe's signed message arrives.
- **The company comes from our own record of the checkout,** never from Stripe's metadata, because metadata is only text that somebody wrote.
- **The link opens our page first, not Stripe's.** Our page checks that the person is the admin who asked. A forwarded link doesn't work for anyone else.
- **A costly action asks first.** Anything that uses a fifth or more of a month's limit shows the share and waits for a yes.
- **Work already running stops on a downgrade.** An import or a report checks the plan again before each step. Rows already saved stay saved.
- **A ChatGPT listing needs its own setting.** OpenAI doesn't let a listed plugin show plans or link to checkout. I planned a setting that keeps the limits and drops the link. It isn't built yet.
- **Dev and production only, no staging,** the same as step 19.

### This step's own resources

- **Cloudflare:** my fourth account, because the third was full. The Worker, the D1 sign-in database, the KV store, four queues and two Hyperdrive configs all belong to step 20 only.
- **Neon:** a shared database and a separate retailer project, each with a production and a dev branch.
- **Test companies:** Sara (Claude) is on the shared database. Omar (ChatGPT) has his own database, and I pointed his company at it before he used any sales data.

## Tests

| What | How | Result | Date |
| --- | --- | --- | --- |
| Unit tests | `npm run test:unit` | 398 passed | 2026-12-26 |
| Integration tests | `npm run test:integration` | 665 of 667 passed. The other two tests were out of date. I fixed them, and they passed when run again | 2026-12-26 |
| Billing tests | `npm run test:billing` | 52 passed | 2026-12-26 |
| Billing tables in production | `npm run db:migrate:all:production` | 0018 and 0019 applied to both databases, 19 of 19 | 2026-12-27 |
| Live, not signed in | `npm run smoke` | up, and it asks for its own sign-in | 2026-12-27 |
| A webhook without Stripe's signature, and one with a false signature | by hand, on the live server | both refused with 400 | 2026-12-27 |
| The limit and the upgrade in Claude, as Sara | by hand ([limit, then Pro](claude.png), [the report after the upgrade](claude-2.png)) | refused at 12 of 12 report months, paid with the test card, then Pro with 48 left | 2026-12-27 |
| The same in ChatGPT, as Omar | by hand ([limit, then Pro](chatgpt.png), [Free, and the confirmation](chatgpt-2.png)) | the same. Omar was still on Free after Sara had paid | 2026-12-27 |
| Did only the right company change? | the plan, checkout and Stripe event rows in Neon | one paid checkout and two Stripe events for each company, all applied. The plan changed 1 to 2 seconds after Stripe's event | 2026-12-27 |
| A cancellation on the live server, as Sara | cancelled the subscription in Stripe | the company moved to Free 2 seconds later. The month's count stayed, so it showed 13 of 12 report months | 2026-12-27 |
| `upgrade_plan` in Claude, as Sara | by hand: "Use the upgrade_plan tool to move us to the Pro plan." ([screenshot](claude-3.png)) | the tool gave a payment link, I paid with the test card, and the company was on Pro again | 2026-12-27 |
| The whole suite again, before the commit | `npm test`, through the work-checker ([report](step-check.md)) | 67 files, 1,073 passed, in about 9 minutes. The typecheck and the architecture check passed too | 2026-12-27 |

### What the live test showed

- **The same confirmation looked different in each app.** Claude got a form from the server. ChatGPT got the plain fallback and asked me to type REPORT.
- **Reports are the quick way to reach a limit.** One 12-month report uses the whole Free allowance.
- **ChatGPT draws the plan twice.** It shows my screen, then its own card with the same figures.
- **Claude showed `upgrade_plan`'s plain link.** It didn't open the page by itself through URL-mode elicitation, so the fallback was the part that ran.
- **Stripe's events really do arrive out of order.** On Sara's second payment, the older event came last. The server recorded it as older and didn't apply it, and the plan stayed right.
- **The server refused a wrong Stripe key.** The first value I saved wasn't a test key. The server kept billing closed until I saved the right one.

### Not done yet

- **`upgrade_plan` hasn't run in ChatGPT.** There I upgraded through the plans page that the limit message links to.
- **URL-mode elicitation hasn't run in a real app.** The automated tests cover it.
- **A cancellation in the middle of an import or a report hasn't been tried on the live server.** The automated tests cover it.
- **The directories:** 20 items are still open in [DISTRIBUTION.md](DISTRIBUTION.md).

## Practice

Practice: not done yet

## Reflection

- What I learned: how to integrate Stripe.
- What was hard, and how I got past it: the Stripe integration was a bit hard, and I got past it with Claude's help.
- What I will learn next on my own: how to integrate Stripe by myself, without Claude's help.
