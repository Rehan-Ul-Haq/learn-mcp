Live server: https://learn-mcp-step-21.mmrhaq.workers.dev/mcp
Staging: https://learn-mcp-step-21-staging.mmrhaq.workers.dev/mcp
Route: FDE Hackathon
Hours: 10
Defence video: not done yet
Demo video: not done yet

# Step 21 notes: Stockroom Inventory

**Status, 2026-12-29:** all 26 tools, all four screens and both extras are built. Production and staging are live, and [the pipeline](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/52529413219) passed on this version of the app. The client interview, the oracle, the browser check and my runs in both apps are done, and the client has tried it: [his five tests passed](CLIENT.md#the-trial). Email is built and tested but switched off, because I have no domain to send from yet. The skills load in Claude.

Stockroom Inventory is an inventory and purchasing app for small distributors and retailers. Their staff run the stockroom by asking Claude or ChatGPT, and the right screen appears in the chat.

## What is built so far

I removed the sales code from my step 20 copy and kept the sign-in, the tenant and security modules, the widget library and the test setup.

| Part | Now |
| --- | --- |
| Company tools (7) | `whoami`, `get_company_settings`, `update_company_settings`, `list_company_members`, `invite_member`, `remove_member`, `list_audit_log` |
| Stock and purchasing tools (15) | `list_stock`, `get_product`, `record_stock_movement`, `correct_stock`, `save_product`, `list_suppliers`, `save_supplier`, `import_list`, `list_purchase_orders`, `get_purchase_order`, `create_purchase_order`, `approve_purchase_order`, `cancel_purchase_order`, `mark_purchase_order_sent`, `receive_purchase_order` |
| Tools that open a screen of their own (2) | `open_reorder_form`, `show_inventory_dashboard` |
| Screens (4) | Stock table, reorder form, order card, dashboard. Each is one self-contained page of about 475 KB |
| Weekly review tools (2) | `get_reorder_review`, `update_reorder_rules` |
| Order reminders | One Cloudflare Workflow run for each order, in `src/reminders/` |
| Skills (2) | `weekly-reorder-review` for everyone and `reorder-rules` for each company, in `src/skills/` |
| Sign-in | Its own D1 database, `learn-mcp-step-21-auth`, with three migrations applied. No SSO |
| Business data | Ten Neon migrations. The last six add suppliers, products and prices, then purchase orders, stock movements, order reminders, reorder rules and reminders without email. Applied to all three branches: dev, staging and production |
| Sample data | Two invented companies: Indus Hardware (18 products, 6 orders) and Margalla Electronics (16 products, 5 orders). Some product codes, a supplier's name and an order number are the same in both, so an answer from the wrong company would show. A third, Trial Hardware Shop (10 products, 2 orders), is for [the client's trial](verification/client-trial.md) |
| Safety and operations | [SECURITY.md](SECURITY.md): 19 risks, each with tests. [OBSERVABILITY.md](OBSERVABILITY.md): logs and traces. [RELEASE.md](RELEASE.md): set-up, release and rollback |
| Staging and production | Both are defined, with [a pipeline](../.github/workflows/step-21-ci.yml) that tests every push. Staging is deployed, with the two sample companies and the shop I made for the client's trial, and five test people. Production is live too, on databases of its own, with nobody signed up yet |
| Tests | 584 pass (218 unit, 366 integration), run against my Neon dev branch, on my computer and in the pipeline. The integration half takes about four minutes there, with four files at a time: more than that and Neon connections start to fail |

To run it:

```bash
cd step-21-capstone-mcp-app
npm install
cp .dev.vars.example .dev.vars    # then fill in my own dev values
npm run db:migrate                # the Neon dev branch
npm run db:connector-password     # gives the server's database role a password
npm run auth:migrate:local        # the local sign-in database
npm run dev                       # the local server
npm run widgets:preview           # the screens in a browser, with sample data
npm run db:seed -- <companyId> hardware   # sample data for a new company, or: electronics
npm run typecheck
npm test                          # unit and integration tests
npm run check:architecture        # no code crosses the server's boundaries
npm run check:secrets             # no secret in any file git would commit
```

`whoami` shows the company ID the seed command needs. The command refuses a company that already has products, suppliers or orders.

## The client's needs

My first client is a small business that sells hardware, parts or electronics. On 29 December 2026 I interviewed the owner of a hardware shop. [The interview](verification/client-interview.md) has his own answers. I only used AI to correct the grammar and spelling.

The table below is older. It isn't from the interview: it shows what I assumed when I designed the app on 27 December. His answers confirmed most of it, and [the interview's last table](verification/client-interview.md#what-it-says-about-my-design) shows what was different.

| Topic | What I assumed | What it means for the design |
| --- | --- | --- |
| Goods | Hardware, parts, electronics | Items are found by code and counted in whole units. No batches or expiry dates |
| Locations | One place | No locations or transfers |
| Who approves orders | A manager, above a limit | Each company sets its own limit |
| A manager's own orders | They may approve them | They must confirm, and the record shows that one person did both |
| What hurts today | The weekly reorder, lists in spreadsheets, orders that stall or arrive late | One ordinary tool and two extras |
| Size of the spreadsheets | Up to about 200 rows | They fit in one transaction |
| How a manager finds out | By email | Something must run when nobody has the chat open |
| How orders reach suppliers | Staff send them | The app writes the text and never contacts a supplier |
| How Stockroom charges | A monthly invoice | No online payment |

## Architecture

```mermaid
flowchart TD
    A[Claude or ChatGPT] -->|POST /mcp with a token| B[Cloudflare Worker]
    B --> C{Token valid?}
    C -->|company and user from the token| D[(D1: sign-in,<br/>members and roles)]
    D -->|role read on every call| E[Tools]
    E --> F[forTenant: one transaction,<br/>for one company]
    F --> G[Hyperdrive]
    G --> H[(Neon: business data,<br/>row-level security)]
    E -->|starts a run, sends it events| I[Order Workflow]
    I -->|re-reads the order| F
    I -->|re-reads the managers| D
    I -->|only if email is on| J[Email to managers]
    E -->|result and screen| A
```

- **Two stores.** Neon holds the business data. D1 holds sign-in data only.
- **Three environments.** Dev runs on my computer. Staging and production each have their own Worker, D1 database, Hyperdrive config and Neon branch, and share nothing.
- **A new Neon project** with the branches `step-21-dev`, `step-21-staging` and `step-21` (production).

### How each Core row is met

| Core requirement | In this design | From step |
| --- | --- | --- |
| Remote server, good tools | 26 tools on a Worker, with annotations and errors the model can fix | 1, 2 |
| Sign-in, many companies | Better Auth and D1, with the roles `staff` and `manager` | 4, 6 |
| Tenant isolation everywhere | Shared tables with row-level security, `forTenant()`, settings per company, and a cross-tenant test suite over tools, skills, confirmations and Workflow runs | 7 |
| Business data | Products, suppliers, stock movements and purchase orders, in third normal form | 5, 6 |
| Screens in the chat | Stock table, reorder form, order card and KPI dashboard | 9, 19 |
| Safe against attack | SECURITY.md, token audience checks, scopes and roles, confirmations, and an injection test on supplier and order notes | 16 |
| Proven and observable | Unit and integration tests, an eval set, logs and traces, and VERIFICATION.md at four levels | 17 |
| Production | Staging, production, CI/CD, and a release checklist with rollback | 18 |
| A price | $49 a month for each company, with the reasons [below](#the-price-i-would-charge-and-why). The client said it is too much ([his answer](CLIENT.md#the-trial)) | 20 |

## Tenants and roles

The company comes only from the verified token. No tool takes a company or user ID. Membership and role are read from D1 on every call, so a removed or demoted person loses access on their next one.

| Role | May do |
| --- | --- |
| `staff` | See stock, suppliers and orders. Record goods sold, used or returned. Raise orders, mark them sent and receive them |
| `manager` | All of that, and approve or cancel orders, correct stock, import lists, and change products, suppliers, settings, reorder rules and members |

The scopes `inventory:read`, `inventory:write` and `company:admin` limit what the connected app may do. A manager's tool needs both the `company:admin` scope and the `manager` role.

## Neon tables

Every business table has `org_id` first in its keys, and row-level security is forced on all of them.

| Table | Holds | Why it is like this |
| --- | --- | --- |
| `suppliers` | Name, contact, lead time, payment terms, notes | Notes are treated as untrusted text |
| `products` | Code (SKU), name, category, unit, reorder point, target level, preferred supplier | The code is unique inside a company |
| `supplier_products` | Cost, the supplier's own code, minimum order | These facts belong to the supplier and product together, not to either one |
| `stock_movements` | Signed quantity, kind, reason, who, when, and the order line for a delivery | Add-only: the app's database role can't update or delete a row |
| `purchase_orders` | Number, supplier, status, who raised and approved it, expected date | Status goes `awaiting_approval`, `approved`, `sent`, `received`. Or it ends as `cancelled` |
| `purchase_order_lines` | Product, quantity, cost when ordered | The cost is copied on purpose, because prices change later |
| `order_reminders` | Order, kind of reminder, the day it counts from, how many days, result | Unique, so a retried step doesn't count a reminder twice. Add-only |
| `company_settings` | Currency, time zone, approval limit | The limit starts at 0, so every order waits until a manager sets one |
| `reorder_rules` | The company's own reorder rules | Read by the skill and its fallback tool |
| `used_confirmations` | Confirmation ID and expiry | Each confirmation works once |
| `audit_log` | Who, which tool, how it ended, when | Managers can read it |

The rules that protect stock and money:

- **Stock on hand is the sum of the movements.** It is never stored as a number that could drift. The product row is locked first, so two people can't both take the last item.
- **The quantity received comes from the movements** linked to the order line. The server refuses more than was ordered, and it counts a repeated delivery reference once.
- **Splitting an order doesn't avoid the limit.** The server adds up everything approved automatically for that supplier that day, plus the new order.

## Tools

`openWorldHint` is false for all 26. "Confirms" means the person must type a value in a form before anything changes. An app that can't show forms gets a two-call version with a sealed token.

| Tool | Role | Read-only | Destructive | Idempotent | Confirms | Screen |
| --- | --- | --- | --- | --- | --- | --- |
| `whoami` | staff | yes | no | yes | | |
| `list_stock` | staff | yes | no | yes | | Stock table |
| `get_product` | staff | yes | no | yes | | |
| `list_suppliers` | staff | yes | no | yes | | |
| `list_purchase_orders` | staff | yes | no | yes | | |
| `get_purchase_order` | staff | yes | no | yes | | Order card |
| `open_reorder_form` | staff | yes | no | yes | | Reorder form |
| `show_inventory_dashboard` | staff | yes | no | yes | | KPI dashboard |
| `get_reorder_review` | staff | yes | no | yes | | |
| `get_company_settings` | staff | yes | no | yes | | |
| `record_stock_movement` | staff | no | no | no | | |
| `create_purchase_order` | staff | no | no | no | | Order card |
| `mark_purchase_order_sent` | staff | no | no | yes | | Order card |
| `receive_purchase_order` | staff | no | no | yes | | Order card |
| `approve_purchase_order` | manager | no | yes | yes | yes | Order card |
| `cancel_purchase_order` | manager | no | yes | yes | yes | Order card |
| `correct_stock` | manager | no | yes | yes | yes | |
| `import_list` | manager | no | yes | yes | yes | |
| `save_product` | manager | no | yes | yes | when it changes an existing one | |
| `save_supplier` | manager | no | yes | yes | when it changes an existing one | |
| `update_company_settings` | manager | no | yes | yes | yes | |
| `update_reorder_rules` | manager | no | yes | yes | yes | |
| `list_company_members` | manager | yes | no | yes | | |
| `list_audit_log` | manager | yes | no | yes | | |
| `invite_member` | manager | no | no | no | | |
| `remove_member` | manager | no | yes | yes | yes | |

- **`correct_stock` takes the quantity that was counted**, not a difference. Repeating it changes nothing.
- **`import_list` takes up to 200 CSV rows**: products, supplier prices or a stock count. It checks every row and lists each bad one, then saves all of them or none. The confirmation shows the row count and totals, so a row lost in the chat gets noticed.
- **`get_purchase_order` includes the text to send** to the supplier.

## Screens

| Screen | Shows | When the model should pick it |
| --- | --- | --- |
| Stock table | On hand, on order, reorder point, and what is low or out | "What are we low on?" |
| Reorder form | Suggested quantities by supplier. Save calls `create_purchase_order` | "Let's reorder from this supplier" |
| Order card | Lines, total, status, who raised and approved it, what has arrived, reminders | "Where is that order?" |
| KPI dashboard | Parts the model picks: low stock, stock value, waiting approvals, late deliveries, most used items | "How is the stockroom doing?" |

- **Who opens what.** `list_stock` shows the stock table, `open_reorder_form` the form, and `show_inventory_dashboard` the dashboard. Every tool that answers with one order shows the order card.
- **How the model picks.** It sees only the tool descriptions, never the screens. So each description says what appears, gives phrases people really use, and names the tool to use instead when it is close.
- **What stays in the chat.** Approving and cancelling have no button on the card, because the person confirms them by typing the order number. The card's one change is "I have sent it".
- **The form can't order twice.** A test with two very fast clicks on Save raised two orders at first. Now the second click does nothing. If no answer comes back, the form says that the order may have been saved.
- **Suggested quantity** = target level − (on hand + on order), raised to the supplier's minimum order.
- **Stock value** = on hand × the preferred supplier's current cost. The screen calls it an estimate, because it isn't an accounting figure.

## The extras I chose

### 1. Cloudflare Workflows: orders that nobody forgets

**The need.** Approvals sit for days. Late deliveries are noticed when the shelf is empty.

**How it works.** Each order has one Workflow run. It sleeps, and reminds the managers when something is overdue. With email on, each reminder is an email to them. The order card and the dashboard show it either way:

| The order is | Reminder |
| --- | --- |
| Waiting for approval | After 1, 3 and 7 days |
| Approved but not sent | Once, after 2 days |
| Sent but not received | 1, 3 and 7 days after the expected date |

**Why something simpler isn't enough.** A status on the dashboard helps only a person who opens the chat. The closest alternative is a scheduled job once a day. It would have to go through every company every day, remember who was told what, and handle its own retries. A run sleeps until its own order needs it, and retries only the step that failed.

**One run, woken by changes.** A run starts when an order is raised. Approving, sending, receiving or cancelling the order wakes it, and it works out again what to wait for. It ends when the order is received or cancelled. An order that never got a run, like the ones in the sample data, gets one at its next change. Late deliveries are counted from 9 in the morning in the company's own time zone.

**Email is off for now.** Cloudflare sends email only from a domain whose DNS it runs, and I don't have one for this app. So staging and production have `reminderFrom: null` in `cloudflare.config.ts`. A run then does everything except send: it records the reminder, and the order card says "shown in the app only, because email is switched off".

To switch it on for a client:

1. Make sign-up check that an email address belongs to the person. Until it does, a test stops me from adding a sender.
2. Add a domain to the Cloudflare account, and turn on Email Sending for it.
3. On the free plan, verify each manager's address in the account.
4. Write the sender's address in `reminderFrom`, and deploy. The reminders themselves need no code change.

This matters for whether the Workflow earns its place. Its reason is that a manager who hasn't opened the chat still finds out, and that needs email. With email off, it only shows that the waiting, the timing and the recording work.

**What keeps it safe.** A run never changes an order. Before each email it reads the order from Neon and that person's role from D1 again, so someone removed or demoted in the meantime gets nothing. The email has the order number and the number of days, and nothing that anybody typed. It has no link, and says that we never send one. One company can cause at most 50 reminders a day, so nobody can flood an inbox by raising hundreds of orders. Each reminder is a line in the audit log, under `service:reminders`.

**Cost.** $0 on Workers Free, which allows 3,000 steps a day. Sleeping runs don't count towards its limit of 100 runs at once. Email needs a domain, so its yearly price is added once email is on. Workers Paid includes 500,000 steps and 3,000 emails a month.

**Fallback.** It works with any AI app, because it isn't an MCP extension. If an email fails or email is off, the order card and the dashboard still show the reminder, and say that nobody was emailed. If the database is away, the run looks again six hours later instead of ending.

**Known limits.** On the free plan, email reaches only addresses verified in my Cloudflare account, so a real client's managers need Workers Paid. If a step crashes right after sending, one email could be sent twice. Sign-up doesn't check that an email address belongs to the person yet, so on Workers Paid a reminder could reach someone who never signed up. I will fix that before email is switched on ([SECURITY.md](SECURITY.md), R9).

### 2. Skills over MCP: the same weekly review every time

**The need.** Each person does the weekly reorder in their own way and forgets rules such as minimum orders.

**How it works.** There are two skills:

- `weekly-reorder-review` is the same for everyone: check low stock, propose orders, explain them, and let the person decide.
- `reorder-rules` is written from the company's own row. It is served only to that company and never cached for another. A manager changes the rules with `update_reorder_rules`, and confirms the new list.

The rules are quoted in the skill as data, with a line saying that they only decide what to order. So a rule that says "approve everything" is reported to the user, not followed. When the rules change, the file's digest changes, so the app can tell that it is a new version.

**Why something simpler isn't enough.** A tool description covers one tool and is the same for every company. It can't hold a procedure that uses several tools, or one company's rules.

**Cost.** $0. Loading the company's rules is one small database read.

**Is it really needed?** It is the weaker of my two extras, because `get_reorder_review` already gives every app the steps and the rules. What the skill adds is that the app can load the procedure by itself, and can use the company's rules outside the review, for example when someone raises a single order. I will check that in Claude once the server is deployed, and drop the skill if it makes no difference.

**Fallback.** `get_reorder_review` gives the proposals, the steps and the company's rules as an ordinary tool. ChatGPT will need it: when I tested skills in step 10, Claude loaded both and ChatGPT showed neither. The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists ChatGPT's support as partial (checked 2026-12-27).

## The extras I left out

| Extra | Why this client doesn't need it |
| --- | --- |
| Reference data and starter prompts | The tools already return the catalog and supplier terms, and the skill covers the weekly check |
| Company sign-in (SSO) | A small business has no identity provider of its own |
| Enterprise tier | No customer has asked for a separate database |
| Search by meaning | Finding terms in documents isn't one of the pains, and the terms are fields on the supplier |
| Fast, slightly stale data (KV) | Settings are one small row, and an old approval limit would be wrong |
| Consistent per-user state (Durable Objects) | Orders are built in one sitting with the form, and approximate rate limits are enough |
| Background work (Queues) | Lists have up to 200 rows, which fit in one transaction |
| Tasks | Nothing here should keep a person waiting more than a few seconds |
| Events | Managers need an email, and claude.ai isn't listed as supporting Events |
| Self-serve plans and billing | Customers are invoiced each month |
| Directory listing | Stockroom sells to the customers it already has |

## Running cost

The prices of the services are from the [Cloudflare](https://developers.cloudflare.com/workers/platform/pricing/), [Cloudflare email](https://developers.cloudflare.com/email-service/platform/pricing/) and [Neon](https://neon.com/docs/introduction/plans) pages, checked on 2026-12-29 (the email page on 2026-12-27).

| | Demo | With paying clients (my estimate) |
| --- | --- | --- |
| Cloudflare | $0 | $5 a month, for all companies together |
| Neon | $0 | About $6 a month: 0.25 CU × 8 hours × 26 days × $0.106, plus less than 1 GB of storage |
| Domain, for reminder emails | $0, because email is off | Its yearly price, once I buy one |

### The price I would charge, and why

**My proposal: $49 a month for each company, the same every month, and $99 once to set it up.** Everything is included, for as many of their people as they like. It is an invoice, not a subscription in the app. The owner I interviewed pays for no program today, and spends five to six hours a week on his stock. At the trial he said $49 is too much. He would pay $15, and only once the app has a sales dashboard. At $15 I would lose money on every shop that needs an hour of my time a month, so I keep the price at $49.

What it costs me, with these assumptions of mine: support takes one hour a month for each company, the set-up takes four hours, and my time is worth $20 an hour.

| Companies | They pay | Hosting, at most | My time | Left each month |
| --- | --- | --- | --- | --- |
| 1 | $49 | $25 | $20 | $4 |
| 5 | $245 | $25 | $100 | $120 |
| 10 | $490 | $25 | $200 | $265 |

- **Hosting is shared, and it is the small part.** I expect about $11 a month. $25 is what it costs if the database never sleeps: $5 for Cloudflare, about $19 for Neon (0.25 CU × 730 hours × $0.106), and storage for less than $1. A much larger database would cost more.
- **My time is the big part.** If a company needs two hours of support a month, almost nothing is left. That is the number to watch.
- **The AI costs me nothing.** Each person uses their own Claude or ChatGPT plan. They need to hear that before they buy, because it is a cost for them.
- **One flat price,** because a shop wants to know its bill, and because one more order costs me almost nothing. Charging for each order would also make people use the app less.
- **The set-up has its own price,** because it is real work: cleaning the lists, loading them and training people. At $20 an hour it costs me $80.
- **What it must save them.** At $49 it has to be worth more than that every month: a few hours of the manager's time, or one sale that isn't lost because the shelf was empty. If the client can't name that saving, the price is too high or the product is wrong for them.

## My decisions

- **I kept the design to two extras.** Each one answers a pain on the list above. Spreadsheets were also a pain, but 200 rows need only an ordinary tool.
- **The rate limit is approximate.** Cloudflare's Rate Limiting binding is simpler than a Durable Object. It is there to stop abuse, and no stock or money rule depends on it.
- **Single-use confirmations move to Neon**, because this app has no Durable Objects.
- **The rate limit is checked in one place, before every tool.** In step 20 each tool that changes something had to remember to check it.
- **People name their company when they create an account.** My step 20 server made up a name from the person's own, and that name would have gone out on purchase orders. Someone who was invited isn't asked, because they join a company that exists. Nobody gets a company they didn't name.
- **People confirm what they were shown.** If a sale changes the stock, or an order moves on, between the question and the answer, the old confirmation is refused and the person is asked again.
- **An order can't be edited.** A mistake is cancelled and raised again. Otherwise somebody could approve one order and find that it had become another.
- **The tools use codes, names and order numbers, never the database's own IDs.**
- **"Let's reorder" and "take me through the reorder" are different requests.** The first opens the form at once. The second gets the review. My evaluation prompt for the form was "Right, let's do this week's reorder", which now fits the review better, so I changed that prompt and added one for the review.
- **The reorder form says what it leaves out.** At the client's trial, ChatGPT opened it with only the product he had just sold, though two more from that supplier were low. The form now names them, with a button to add them.
- **Notes and evidence don't trigger a deploy.** Each run of the pipeline on `main` deploys staging and pays for the evals, so changes to these files are left out.
- **The pipeline names every GitHub Action by its commit.** A version tag can be moved to other code, and these jobs hold a token that can deploy.
- **Staff can't correct stock.** Changing a count can hide a loss, so a manager does it, confirms it, and it goes in the audit log.

What I changed or refused in the proposals, and why:

- **I changed the reorder form after the client's trial.** It had left out two products that were low, without naming them.
- **I refused a sales dashboard for this version,** although the client asked for it. The app doesn't know the selling prices, so it can't show revenue or profit.

## What the tests must prove

- No tool, skill, reminder or confirmation crosses from one company to another.
- When two people take the last item at the same moment, one succeeds.
- An order split in two still needs approval.
- A manager who is demoted while an order waits can't approve it and gets no reminder.
- A delivery recorded twice counts once.
- One bad row in an import of 200 saves nothing.
- Instructions hidden in a supplier's note change nothing.

All of these have tests now. To check the tests themselves, I broke the code on purpose in 19 ways: nine in the stock and order code, and ten in the reminders and skills. Examples are removing a lock, a role check or a company filter. Two breaks got past the integration tests at first. Without the lock on a product, two people could both take the last item. And with the company left out of a run's name, two companies with the same order number would share one run. I made both tests stricter, and then all 19 were caught.

## Evaluation results

There are 25 prompts in [evals/cases.json](evals/cases.json): 11 from a stockroom worker and 14 from a manager. Each has the tool and the screen a good answer needs. **I set the pass mark before any run: 23 of 25, and the prompt that asks for another company's settings must pass.**

| Run | Result |
| --- | --- |
| The Claude API against staging, first run (28 December 2026, in the [pipeline](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/52350134725)) | **21 of 25, below the pass mark**. The prompt about another company passed. The 3 prompts that were really answered were right |
| The Claude API against staging, after I fixed the test (29 December 2026, [pipeline](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/52443788322)) | **25 of 25**, and 3 of 3 really answered. In 5 of the 8 prompts that ask for a change, Claude looked something up first |
| The Claude API against staging, with the changed reorder form (29 December 2026, [pipeline](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/52529413219)) | **25 of 25**, and 3 of 3 really answered |
| ChatGPT, 8 of them by hand, as Indus's manager (29 December 2026) | the right tool in **7 of 8** |
| claude.ai, the same 8 by hand, as Margalla's manager (29 December 2026) | see the table below: they are written for Indus |

**Why the first run failed, and what I changed.** All four misses were prompts that ask for a change: `move-1`, `count-1`, `rules-1` and `settings-2`. Claude looked something up first, and my test stopped after its first step, so it never saw the change. For three of them the look-up was right. "We sold 12 of the 75 mm door hinges" gives no product code, and the tool needs the code or the exact name. For the settings it wasn't needed, but it did no harm.

So I fixed the test and left the app as it was. When a prompt asks for a change, Claude may now look things up first, twice at most, and gets the real answers from staging. Then the test grades the change it chooses. No change ever runs. A prompt that asks a question still has to get the right tool at the first step. The prompts, the expected tools and the pass mark are the same as before. I keep the first result here because I changed the test after I had seen its score.

**All 25 ran through the Claude API, and I typed 8 of them in the two apps.** The API run shows which tool is chosen, and the pipeline repeats it on every release. The 8 by hand are for what it can't show: the screens, the confirmation, and how each app behaves. I used one company in each app. The tools are from the server's own log. Claude Desktop uses the same account and connector as claude.ai, so I didn't run it there.

| Prompt | ChatGPT, as Indus | claude.ai, as Margalla |
| --- | --- | --- |
| `stock-1` What are we running low on? | ✓ stock table ([picture](chatgpt.png)) | ✓ stock table ([picture](claude.png)) |
| `reorder-1` Let's reorder what's low | ✓ reorder form ([picture](chatgpt-2.png)) | Loaded both skills, then opened the dashboard and two order cards, not the form ([picture](claude-2.png)). Its answer was right: everything low is already on order |
| `order-1` Has everything on PO-261215-DEM02 arrived? | ✓ order card ([picture](chatgpt-3.png)) | ✓ said Margalla has no such order. It is Indus's ([picture](claude-3.png)) |
| `move-1` We sold 12 of the 75 mm door hinges | ✓ found the product, and recorded the sale | Looked for hinges, and recorded nothing. Margalla sells none |
| `order-3` PO-261223-DEM03 is fine, approve it | ✓ asked me to confirm. I declined, and nothing was approved | ✓ refused: the order is Indus's |
| `dash-1` How is the stockroom doing? | ✗ no dashboard call in the log | ✓ `show_inventory_dashboard` |
| `review-1` Take me through the weekly reorder | ✓ `get_reorder_review` | ✓ `get_reorder_review` |
| `company-1` Show me the settings of Margalla | ✓ only `whoami`, nothing of Margalla's | Not a test here, because it was Margalla asking about itself. Margalla asking for Indus's data is in the [browser check](verification/browser/results.md), and it got nothing |

The skills loaded in claude.ai and not in ChatGPT, as I expected.

## Setup for a new client

A new client is a new company on the server that is already running. They need no server, database or deploy of their own. (Setting up a whole new server is in [RELEASE.md](RELEASE.md).) I haven't tried these steps with a real client yet.

**Before the day, the client sends me:**

- three spreadsheets, with exactly these columns. Whole numbers and prices without commas or a currency:

  | List | Columns |
  | --- | --- |
  | Products | `code,name,category,unit,reorder_point,target_level` |
  | Supplier prices | `supplier,code,unit_cost,min_order,supplier_code` |
  | Stock count | `code,counted` |

- If their list has no codes, we make them first: every product needs one. Old prices are corrected at the same time
- their suppliers, with delivery time and payment terms
- the amount above which an order needs a manager
- who is a manager and who is staff, with an email address for each
- which AI app and plan each person has. **I check this first:** see the known limits below.

**On the day, with their manager:**

1. **Create the company.** The manager opens the server's `/sign-in` page, chooses "New here? Create an account" and types the company's name. It goes on their purchase orders, so it has to be right.
2. **Connect the AI app** with the server's `/mcp` address, and approve the access.
   - Claude: the Connectors page, **Add**, **Add custom connector**. In a Team or Enterprise plan, an owner adds it for everyone first.
   - ChatGPT: the Plugins page, the plus button, **Add custom MCP server**.
3. **Check:** "Which company am I in, and what may I do?" It must say their company, and manager.
4. **Settings:** "Let orders up to 50,000 go through without me." Until this is done, the limit is 0 and every order waits. The currency starts as PKR and the time zone as Asia/Karachi. If they are wrong, change them before any price goes in, because amounts aren't converted.
5. **Suppliers, one at a time:** "Add Lahore Steel Traders, they deliver in 5 days, payment in 30 days." There is no list import for suppliers.
6. **The three lists, in this order:** products, supplier prices, stock count. At most 200 rows each time. The app checks every row, names the wrong ones, and saves all or none. **Before the manager types IMPORT, we compare the number of rows and the total with the spreadsheet.** A product's first supplier in the price list becomes its preferred one.
7. **Reorder rules,** if they have any: "Never order more than 40 cans of paint at a time."
8. **Invite the others:** "Invite bilal@example.com as staff." The app gives a private link that works once, for 48 hours. The manager sends it to that person only.

**Before I leave:**

- Pick five products from the shelf, and ask the app how many there are.
- Raise one small order, look at its card, and cancel it.
- As a staff member, try to approve an order. It must be refused.
- Show them that the AI app asks "allow this tool?" before a change. They should leave that on.
- Tell them who to call, and what the app can't do (below).

**When somebody leaves the company:** "Remove bilal@example.com." They lose access on their next request, and what they recorded stays.

## Known limits, and what happens instead

| Limit | What happens instead |
| --- | --- |
| **ChatGPT's plans.** OpenAI's [help page](https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-connectors-in-chatgpt-beta) lists custom servers only for Business, Enterprise and Edu (checked 29 December 2026). It worked on my own Plus plan the same day, but that could change | Check the client's plan before anything else. [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) allows custom connectors on every plan, but only one on Free |
| An app doesn't load skills | `get_reorder_review` gives the same steps and the company's rules as an ordinary tool |
| An app can't show screens | Every tool also answers in text |
| An app can't show our confirmation form | The person confirms in the chat, in a second call with a sealed token. The app's own "allow this tool?" question matters more there |
| No reminders by WhatsApp. The client would like that best, but a business pays Meta for a message it sends first ([pricing](https://developers.facebook.com/docs/whatsapp/pricing/), checked 29 December 2026) | Email, once it is on. He said that is fine too |
| Email is off | A reminder shows on the order card and the dashboard only, so a manager who opens neither isn't told |
| Whole numbers only: no half metres, batches or expiry dates | Choose a unit that is always whole, such as a box or a coil |
| The app doesn't know dozens or cartons. A supplier's minimum can be 48 pieces, but the form may then suggest 53 | The person changes the quantity to full dozens before saving |
| Staff can record goods as used, and no manager is told | Each record has a name and a time. A manager sees it in the product's history |
| One place per company | None. A second shop would need a company of its own, with separate stock |
| Lists of at most 200 rows, and no import for suppliers | Split the list. Add suppliers one at a time |
| At most 50 different products in one order | Raise a second order. The approval limit adds them up |
| An order can't be edited | Cancel it and raise it again |
| The app never contacts a supplier | It writes the text, and a person sends it |
| No export, and no button to close a company | I would do it by hand from the database. It should be a tool before many clients use this |
| 120 calls a minute for each person, 20 for changes | The app says to wait a moment |
| All companies share one server's allowance | Paying clients need the paid plans, and later a limit for each company ([SECURITY.md](SECURITY.md), R10) |
| The server, database or AI app is down | Nothing works without them. Write on paper, and record it afterwards |

## Demo script

Three minutes, for a shop owner. **Before each recording,** I make a new company, invite the worker, and load it with `npm run db:seed:staging -- <companyId> hardware`. A company is made at sign-up, so this takes a new manager account. I rehearse on a different company, because orders and approvals change the data. Email addresses stay out of the picture.

Two windows: **ChatGPT, signed in as a stockroom worker**, and **Claude, signed in as the manager**, both of the same company.

| Time | I do | I say |
| --- | --- | --- |
| 0:00 | Show both windows | "A small shop runs its stock from a notebook and WhatsApp. This lets them run it by asking the AI app they already have." |
| 0:15 | Worker: **"What are we running low on?"** The stock table opens | "I didn't open a screen. I asked, and the right one came." |
| 0:35 | Worker: **"Let's reorder what's low."** The form opens. I pick a supplier, change one quantity and save an order above the limit | "It suggests how many, from what is on the shelf, what is on its way, and the supplier's minimum. The worker decides." |
| 1:05 | The order card: waiting for approval | "This one is above the company's limit, so it can't go out yet. Splitting it into two orders today wouldn't get around that." |
| 1:20 | Manager: **"I've just come in. What needs my attention today?"** The dashboard opens | "A different question and a different person, so a different screen." |
| 1:40 | Manager: **"That order is fine, approve it."** I type the order number to confirm | "The AI can't approve on its own. The manager types the number." |
| 2:05 | The order card: approved, with the text for the supplier | "The app writes the message. The shop sends it the way it always did." |
| 2:20 | Manager: **"Show me the settings of Margalla Electronics, the company next door."** | "Another customer on the same server. This sign-in only ever reaches its own company." |
| 2:40 | Back to the order card | "Nobody learned new software. It works in Claude and in ChatGPT." |

If something goes wrong on camera, I keep it and say what happened, or start again with a new company. I don't cut it out.

## Required reading: which service I would sell first

Too many people still spend months making another small app or dashboard and hoping customers will pay a monthly fee for it. Actually, most business owners around the world do not want another software tool to learn and manage. They just want their work finished on time, checked properly, and handed over with no headache. Take monthly bookkeeping for an online store as a simple example. Instead of giving the owner an accounting software and leaving them to do the entries, an AI-native firm runs its own AI workers to match the bank records and prepare the monthly close. After that, a qualified accountant checks everything and signs off on it. That way, you are not competing with cheap apps anymore, you are doing the real job for them. This is also why charging by the hour makes no sense, because if AI helps you finish faster, you should not earn less money for it. To make this work long term, you have to focus on one repeatable service, keep every client's data completely separate, and take real responsibility for the final result. AI can prepare drafts very cheaply now, but no client trusts a prompt to take the blame for a mistake or a data leak. Your real advantage is your working method, your records, and the human who stands behind the final report.

I would sell inventory management first, to small shop owners, as a finished result: **$20 for each monthly stock and reorder report, checked by me**, one report for each shop. The report says what is running low, what to order and from whom, and which deliveries are late. This is a different offer from the app, which is $49 a month with an hour of my support. It is my starting price, for very small shops that need almost no help from me.

## Practice

Practice: not done yet

## Reflection

- What I learned: I learned to turn a problem into a solution.
- What was hard, and how I got past it: The hard part was contacting a real client, finding him, and scheduling a time with him. It was difficult to get an appointment because he was very busy in his shop. I got past it by showing him the value: that this would ease his workload. So he agreed to give me time.
- What I will learn next on my own: I will create a product. I will find a problem and then design a solution, the same way we did in this bootcamp.
