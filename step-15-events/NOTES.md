Live server: https://learn-mcp-step-15.rehan-panaversity.workers.dev/mcp
Route: FDE Hackathon
Hours: total 3
Defence video: not recorded yet (step 15 ends milestone 4: defence 4 is required)

# Step 15 notes: Events

## What I built and how to run it

Step 15 lets the server tell clients when something happens in a company, through the MCP Events extension (`io.modelcontextprotocol/events`), instead of the model asking again and again.

| Part | What it does |
| --- | --- |
| `src/events/definitions.ts` | The two events, `order.created` and `sales.threshold_reached`: names, descriptions for the model, strict Zod payload schemas, the `events/list` entry (JSON Schema from the same Zod schemas) and each event's dedupe key |
| `test/event-definitions.test.ts` | What a payload may carry and may not (no extra fields, no company ID, a cleaned customer name), and the dedupe keys |
| `db/migrations/0016_event_outbox.sql` | The outbox table: every event, its envelope (company, user, request) and `published_at`; unique per happening `(org_id, name, dedupe_key)`; row-level security like every business table |
| `src/events/outbox.ts` | Records events inside the order's transaction (`recordOrderEvents`, `recordTargetCheck`), then `publishEvents` sends them to the queue after COMMIT, never throwing; the SQL `events/poll` reads |
| `src/sales/place-order.ts`, `src/imports/consumer.ts` | `create_order` and `submit_draft` record `order.created` and check the target; an import batch checks the target only |
| `src/events/delivery.ts` | The events queue's consumer: reads the event as its company, lists the company's current members from D1, POSTs to each one's verified webhooks it hasn't sent yet, then marks the event published; the dead-letter consumer gives up cleanly |
| `src/events/webhook.ts` | Our own webhook checks (https only, port 443, no private, local or documentation address, by DNS-over-HTTPS, checked again before every POST, no redirects followed), Standard Webhooks signing, the 5-second POST and the verification challenge |
| `src/events/relay.ts` | Once an hour: re-sends events that committed but were never published, and deletes events older than 30 days, as `service:events-relay` |
| `src/events/extension.ts` | `events/list`, `events/poll`, `events/subscribe` (webhook only), `events/unsubscribe`, the capability, and the `Mcp-Name` header check the SDK doesn't do for these methods |
| `src/state/user-state.ts` | Each user's webhook subscriptions (at most 10, 1 hour by default, 24 hours at most) and a log of what each has already been sent |
| `src/events/next-steps.ts` | What the model can do next: every event carries, in `_meta["com.stockroom/nextSteps"]`, the exact tool calls that follow from it (a report task, a widget), with `ask_user_first` on anything that starts work |
| `test/events.test.ts`, `test/webhook.test.ts` | Emitting, the target, delivery, the Events methods, the example flow; the URL guard and signing (no real network calls) |

| `src/tools/list-recent-events.ts` | The fallback for clients without Events (Claude): the same events from the same outbox, newest first, with the same next steps, paged by cursor; read-only |
| `tests/tenancy/cross-tenant.test.ts` | Step 15's attack: an event planted in the victim, then polling from the very beginning and from the victim's own cursor, `list_recent_events`, a forged queue message and a webhook in the attacker's company; plus `event_outbox` in the row-level-security sweep and `list_recent_events` in the every-tool sweep |
| `scripts/recent-events.ts` | `npm run events:recent:production`: the newest events in the outbox and whether each was published, read-only, as the owner |

### From an event to a report task or a widget (prompt 5)

An event only says what happened. So each one also says what can follow, as tool calls with the arguments already filled in from the event:

| Event | Next step | Asks the user first? | What the user sees |
| --- | --- | --- | --- |
| `order.created` | `list_orders` with `from` and `to` = the order's date | No (read-only) | The OrdersTable widget, with the new order in it |
| `sales.threshold_reached` | `generate_sales_report` with `from_month` = `to_month` = the month | **Yes**: it starts work | A task with the TaskStatus widget (a client with Tasks), or a report ID to follow with `get_report_status` |
| | `get_sales_summary` by product for the month | No (read-only) | The SalesChart widget |

The widgets aren't sent with the event: each tool already names its screen in `_meta.ui.resourceUri`, and `widget` in the hint only tells the model what the user will see. Arguments come only from IDs, dates and months, never from the customer name, so text people typed can't end up in a tool call. And an event is never permission: the report tool still checks the caller's rights when it runs.

**The example flow** (a client with Events; `test/events.test.ts`, "the example flow", runs exactly this):

1. Ana's client polls both events from now: `events/poll {"name":"sales.threshold_reached","arguments":{},"cursor":null}` gives a cursor.
2. Bilal records an order with `create_order` that takes December's sales past the playbook's target of Rs 1,000. In the same transaction, the outbox gets `order.created` and `sales.threshold_reached`.
3. Ana's next poll (30 s later, `nextPollMs`) returns:
   ```json
   { "eventId": "…", "name": "sales.threshold_reached", "timestamp": "2026-12-22T…Z",
     "data": { "month": "2026-12", "total": 1500, "threshold": 1000, "currency": "PKR" },
     "_meta": { "com.stockroom/nextSteps": [
       { "tool": "generate_sales_report", "arguments": { "from_month": "2026-12", "to_month": "2026-12" },
         "ask_user_first": true, "widget": "ui://stockroom/task-status.html" },
       { "tool": "get_sales_summary", "arguments": { "group_by": "product", "from": "2026-12-01", "to": "2026-12-31" },
         "ask_user_first": false, "widget": "ui://stockroom/sales-chart.html" } ] } }
   ```
4. The model tells Ana: "December has passed its target (Rs 1,500 of Rs 1,000). Shall I build December's sales report?" and shows the sales chart straight away (read-only).
5. Ana says yes. The model calls `generate_sales_report` with exactly those arguments: a task, shown by the TaskStatus widget, which she follows to the finished report (step 14); an admin then approves it.
6. The `order.created` event leads the same way to `list_orders` for that day, and the OrdersTable widget shows Bilal's order.

In Claude, which doesn't support Events yet, the same flow starts from `list_recent_events` (prompt 6) when Ana asks "anything new?": it returns the same events with the same next steps.

**How to run it** (from `step-15-events/`, with `.dev.vars` pointing at my `step-15-dev` branches):

```bash
npm install
npm run dev                  # local Worker at http://localhost:5173/mcp
npm run typecheck
npm test                     # tests in the Workers runtime, against step-15-dev
npm run deploy               # learn-mcp-step-15 on the second Cloudflare account
```

### The Events extension in my words (prompt 2)

- **Opt-in on both sides:** the server declares `io.modelcontextprotocol/events` in `server/discover`; a client declares it on each request (protocol 2026-07-28, no session). `events/list` describes each event: name, description, delivery modes, `inputSchema` (subscription arguments) and `payloadSchema`.
- **Poll:** no subscribe step. The client calls `events/poll` with a cursor (`null` = from now) and gets events, a new opaque cursor, `hasMore` and `nextPollMs`. The server keeps nothing per client.
- **Push:** the client holds one `events/stream` request open and gets `notifications/events/event` over SSE, with heartbeats; it reconnects with its last cursor.
- **Webhook:** `events/subscribe` with an `https` URL and a secret the client chooses; the server POSTs each event signed Standard Webhooks style (`webhook-id`, `webhook-timestamp`, `webhook-signature`), retries for a short while, and the client re-subscribes before `refreshBefore`. Before the first event the server must check the receiver wants it (a verification challenge), and it must refuse private addresses and redirects.
- **Every event** has an `eventId`, so a client that gets one twice can ignore the copy: delivery is at least once, never exactly once. Getting an event is not permission to act.

## My decisions

- **Two small events, carrying IDs not records.** `order.created` has the order number, date, customer's business name, total, currency and line count; `sales.threshold_reached` has the month, total, target and currency. No emails, phones, addresses, order lines or user IDs, and no company ID: the tenant envelope (`orgId`, `userId`, `requestId`) travels with every event on our side only. The schemas are strict, so a field can't be added by accident. The customer name was typed by people, so it is cleaned to one plain line and the description tells the model it is data, not an instruction (book lesson 17.7).
- **The threshold is the playbook's `monthly_target`** (set by admins with `update_company_playbook`), not a new setting. It is exactly Stockroom's "monthly target crossed", and `company_settings.sales_threshold` already means something else (the size of one large order). A target of 0 means no event.
- **Once per month per target, enforced by Postgres.** The crossing is recorded in the outbox in the same transaction as the order, with a unique key `<month>:<target>` (`2026-12:500000.00`), so later orders that month send nothing more, and raising the target can fire again. This differs from the README's "What you will build", which keeps "the last threshold sent" in each user's `UserState`: a Durable Object can't take part in the order's Postgres transaction, which prompt 4 requires, so `UserState` keeps which events it has already delivered to each webhook instead.
- **Imported orders send no `order.created`.** One import can add hundreds of orders, and an event per row would flood a client. Imports still count toward the monthly target, so an import can send `sales.threshold_reached`.
- **Poll and webhook first, push only once it works.** `events/stream` holds one request open per subscriber; whether `createMcpHandler` can stream notifications during a request is still to be tested, so `events/list` doesn't promise push yet.
- **Only the current month announces a target.** An order dated last month, or an import of last year's history, would otherwise announce targets "reached" long ago.
- **Two orders crossing the target at the same moment send one event, not zero.** Each would add up the month without the other's uncommitted order and stay under the target. A per-company advisory lock (`pg_advisory_xact_lock`) makes the second wait for the first to commit, then count it. The lock is only taken when the company has a target. A test runs two orders at once.
- **The outbox's safety net runs once an hour, not every minute.** The relay opens every company's database; every minute would keep Neon's compute awake around the clock and use up the free plan's compute hours. Only webhooks wait for it: `events/poll` (and `list_recent_events`) read the outbox directly.
- **Webhooks are checked by us, not the platform.** https only, port 443, no credentials in the URL, no `localhost`/`.local`/`.internal` names, and every address the host resolves to must be public (DNS over HTTPS), checked at subscribe time and again right before every POST. Redirects are never followed. A receiver must echo a random challenge before it gets its first event. **Known limit:** a Worker's `fetch()` can't be pinned to the address we checked, so a DNS answer that changes between the check and the POST (DNS rebinding) isn't fully closed; checking again before each POST narrows the window. The client's webhook secret is stored in the user's Durable Object, because we need it to sign each delivery.
- **Retries:** a failed POST (5xx, timeout) is tried 5 times over about 7.5 minutes; 410 removes the subscription; 413 and redirects aren't retried. An event that runs out of tries is marked published so the relay doesn't loop it, and stays pollable.
- **Claude Code couldn't sign in until a fix in step 15.** It registers `http://localhost/callback` and then signs in from a random port (`http://localhost:<port>/callback`). Better Auth accepts that, as OAuth for native apps requires (RFC 8252, section 7.3), but our consent page compared the address exactly and showed "Your sign-in has expired". `redirectMatches` in `src/auth/pages.ts` now lets a loopback address use any port, with scheme, host, path and query still exact (`test/redirect-matches.test.ts`). Claude and ChatGPT use fixed web addresses, so they were never affected. Deployed as version `f3910aec`.
- **A webhook "secret" in commit `1b75c9b` is not a secret.** The tests used the Standard Webhooks spec's published test vector (a `whsec_…` string) as a fake subscriber's secret, and GitHub's secret scanning flagged it as a possible Stripe webhook secret. It is public example data: signing the spec's example message with it gives exactly the spec's published signature (`signWebhook` test in `test/webhook.test.ts`), and it belongs to no account. The server never keeps a webhook secret of its own (each client brings one). Nothing needed rotating, and I didn't rewrite published history. The next commit replaced it: tests now make a random secret each run (`test/helpers/webhooks.ts`), and the one signature test that needs the spec's vector builds it from two parts, with a comment saying why.
- **Events are announced twice in `server/discover`:** the standard `extensions["io.modelcontextprotocol/events"]`, and a top-level `events: {}`, which ChatGPT's MCP Events docs show (they follow an earlier draft). Other clients ignore the extra key, and the standard one stays. Workers Logs is on (`observability: { enabled: true }`), and every `events/list` and `events/subscribe` is logged with the company, user and client, plus the callback's host only (never its path or the secret). Deployed as version `1b8a648d`.
- **`Mcp-Name` is checked by us for the Events methods** (400, `-32020` on a mismatch), because the SDK only checks it for tools, prompts, resources and tasks. A request with no header is let through, for clients that don't send it yet.

### Where subscriptions live: the trade-off (prompt 4)

I kept webhook subscriptions **per user, in their `UserState` Durable Object**, as the README's "What you will build" says, rather than one Durable Object per company.

| | Per user (`UserState`, chosen) | One object per company |
| --- | --- | --- |
| Fan-out for a company-wide event | Ask every member's object: one call each (a handful for a Stockroom company) | One call |
| A removed member | Never asked: the fan-out starts from D1's **current** member list, so authority at run time comes for free | Their subscriptions are still in the company's object; every delivery must check each subscriber's membership |
| What one object holds | One person's URLs and secrets | Every member's URLs and secrets in one place |
| Hot spot | None | One object serves every event of a busy company |

For a few members per company, a few extra calls is a small price for never reading a removed user's subscriptions. If a customer had hundreds of members subscribed, I'd switch to a per-company object (named from the company ID with the tenant helper) and check membership per subscriber.

**Threshold state** isn't in a Durable Object at all: "this month's target was reached" is the outbox row with the unique key `<month>:<target>`, written in the order's transaction. A Durable Object can't be part of that transaction, so keeping it there could miss or double an announcement. `UserState` instead keeps which events each webhook has already been sent, which is what stops a duplicate POST.

## Tenant isolation

- **Every event is stored and read as its company.** The outbox has `org_id` and forced row-level security; recording, polling and delivering all go through `forTenant`, with the company from the verified token (or, in the consumer, from the queue message's envelope, re-checked against the outbox).
- **Payloads never carry the company or a user.** The envelope (`orgId`, `userId`, `requestId`) travels on the queue message and in the outbox row, never to a client.
- **Delivery only reaches the event's company.** The consumer reads the event under the envelope's company (a message naming another company with this event's ID finds nothing), then asks only that company's current members for subscriptions. Subscription IDs hash company, user, event and URL, so two users' subscriptions never collide.
- **Tested** in `test/events.test.ts`: another company's poll sees none of the shop's events (with its own cursor or the shop's); a webhook in another company gets no POST; a forged message is dropped; a removed member gets nothing. _(Prompt 6 adds the cross-tenant suite.)_

## Triggering each event and confirming it arrived

**Once, before testing:** sign up again in each client (the sign-in database is new), Sara in Claude and Omar in ChatGPT; Claude then seeds the demo data and makes Omar's company the enterprise company.

**`order.created`**
1. In Claude or ChatGPT: "Create an order for Lahore Tikka House: 2 Canola Oil 5L." (any customer and product of the company).
2. Confirm it arrived:
   - **Claude** (no Events): "Anything new in my company?" calls `list_recent_events`, which lists `order.created` with the new order number and offers to show it in the orders table.
   - **ChatGPT** (webhook): if ChatGPT subscribed, the live logs show `events.subscribed` once, then `events.delivered` with `sent: 1` for the order. Either way, `list_recent_events` shows it too.
   - **Terminal:** `npm run events:recent:production` shows the event, its payload and "published after … s". (Omar's company: add `-- HYPERDRIVE_RETAILER`.)
   - **Live logs:** ask Claude to run `npx cf observability tail --worker learn-mcp-step-15`, and look for `events.queued` then `events.delivered`.

**`sales.threshold_reached`**
1. As a company admin: "Set our playbook's monthly target to Rs 1,000; keep the product terms and sign-off steps." (`update_company_playbook`; any target at or below this month's sales plus the next order works.)
2. Create any order dated this month.
3. Confirm it arrived the same ways: `list_recent_events` (or ChatGPT's webhook) shows `sales.threshold_reached` for the month, with the total and the target, and its next steps: build the month's report (the model asks first) and show the sales chart.
4. It is sent once per month per target. To see it again, set a different target and create another order.

## Claude and ChatGPT support

The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) (checked 2026-12-22, it gives no date of its own) lists **no Events support in claude.ai or Claude Desktop**, **webhook only in ChatGPT**, and poll and push in Claude Code. So Claude will use the `list_recent_events` fallback, ChatGPT needs webhook delivery, and Claude Code can test poll.

**Tested in Claude Code (2026-12-22, `claude.png`).** Claude Code is the one Claude client with Events (poll and push, behind `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`). I added the server with `claude mcp add --transport http stockroom-15 …` and signed in as Sara (this needed the loopback sign-in fix above). The claude.ai connector of the same server failed to list events in Claude Code ("connected on an MCP revision too old for events"), as Claude Code's docs say connectors aren't supported for events yet. Through the server added directly, Claude Code listed both events, subscribed to both **by poll** (we don't offer push), and when I created order `SO-261222-V9XP6` it reported "New order: Lahore Tikka House placed order SO-261222-V9XP6, dated 2026-12-22, for PKR 6,200 with one order line" without being asked. The event reached the model **without its `_meta`**, so Claude Code drops `_meta` on delivery and the model didn't see the next steps; it still offered `list_orders`, from the event's description. In claude.ai and Claude Desktop, `list_recent_events` is the way.

**Tested in ChatGPT, as Omar (2026-12-22, `chatgpt.png`, `chatgpt-2.png`).** After the app was rescanned, the Worker logs show ChatGPT (`openai-mcp/1.0.0`) calling `server/discover`, `tools/list` and **`events/list`** (logged as `events.listed` for Omar's company and `https://chatgpt.com/oauth/client.json`), but **never `events/subscribe`**: ChatGPT said "the event subscription service still returns a 404 error", which is its own service, not our server. Its docs say Events are available in "eligible ChatGPT conversations … when the task runs in the cloud, and with dots", under workspace controls, so an ordinary chat can't subscribe yet. With the fallback, it worked: Omar created `SO-261222-W8GWM`; the outbox in his own database recorded `order.created` and published it after 6.7 s (`events.queued`, then `events.delivered` with `sent: 0`, because no client had subscribed); and "Anything new in my company?" returned it through `list_recent_events`. It never appeared in Sara's outbox or in Claude Code, which was polling as Sara the whole time.

**Why `sent: 0` matters:** the server can only deliver an event to a client that subscribed (a webhook URL, or the client polling). Without a subscription the event waits in the outbox until someone asks. That's the difference I saw between Claude Code, which told me about Sara's order without being asked, and ChatGPT, where I had to ask.

## Setup and resources

- **Copied from step 14:** source and config only (no README, NOTES, screenshots, `node_modules`, `.cloudflare`, `.dev.vars` or `.dev.vars.production`; `.dev.vars.ai` on purpose, because its Workers AI token belongs to the account). The step number changed to 15 everywhere except `db/migrations/`, whose applied files are checksummed.
- **My own resources (second Cloudflare account):** D1 `learn-mcp-step-15-auth` (`4fbf2a04…`, auth migrations 0001 to 0005 applied locally and remotely), KV `learn-mcp-step-15-settings` (`c71942f5…`), queues `learn-mcp-step-15-order-imports` and `-dlq`. The Workflow `learn-mcp-step-15-sales-report` and the `UserState` Durable Object are created on deploy. Hyperdrive `learn-mcp-step-15` and `learn-mcp-step-15-retailer` still to create. Nothing is shared with step 14, which stays live for grading. This step fills the account's 10 Hyperdrive configs.
- **Neon:** `step-15` and `step-15-dev` in the shared project (from step 14's) and in the retailer project (from its step-14 branches). Migrations 0001 to 0015 came with them. I pasted the four owner strings; Claude checked, without printing them, that all four endpoints are different and none is step 14's. `db:connector-password` set the connector's password on both dev branches.
- **A fresh `BETTER_AUTH_SECRET`** in `.dev.vars` (not step 14's).
- **Deploy (2026-12-22):** migration 0016 on both production branches, then version `7cc42236` with a new `BETTER_AUTH_SECRET` from a secrets file outside the repo (`--secrets-file`; `cf workers secrets update` can't add a secret before the Worker exists). After prompt 6, version `36c1e9e9`: the secret carried over, and the deploy attached the hourly schedule and the consumers of all four queues.
- **Seeding (2026-12-22):** Sara (`ykeiAYv0…`, shared) and Omar (`C2nz4D2f…`) signed up again. A `tenants` row (`enterprise`, `HYPERDRIVE_RETAILER`) routes Omar's company to the retailer database, added before he ran anything. `db:seed:production` copied the Indus Traders demo into Sara's company (323 spreadsheet rows, 7 categories, 19 products, 13 customers, 150 orders, 332 lines), and `embed:production` loaded 15 policy passages and 19 product descriptions. The retailer's `step-15` branch still held step 14's Omar company (`curIeKMN…`): with my approval, in one transaction on that branch only (checked by its host), Claude copied its sales into Omar's new company with `db:seed`'s own statements (323 spreadsheet rows, 7 categories, 19 products, 13 customers, 150 orders, 332 lines, each count checked), deleted the old company, and checked from the catalog that every table with an `org_id` holds only his company before committing; then `embed:production` loaded his 15 passages and 19 product descriptions. Step 14's leftover Sara company (`s9QLcJLF…`) was deleted from the shared `step-15` branch the same way; the demo companies and the new Sara company were left as they were. Step 14's own branches weren't touched.
- **Step 15's own resources:** queues `learn-mcp-step-15-events` and `learn-mcp-step-15-events-dlq`, a Cron Trigger (minute 17 of every hour), and migration 0016 on both dev branches (production at deploy).

## Tests

| What | How | Result | Date |
| --- | --- | --- | --- |
| Baseline: step 14's suite on the new branches | `npm test`, before any event code | 39 files, 620 tests passed | 2026-12-22 |
| Event definitions | `npx vitest run test/event-definitions.test.ts` | 9 passed | 2026-12-22 |
| Emitting, outbox, queue delivery, webhooks (prompt 4) | `npm test` | 41 files, 761 tests passed | 2026-12-22 |
| From an event to a task or widget (prompt 5) | `npm test` | 41 files, 763 tests passed | 2026-12-22 |
| `list_recent_events`, cross-tenant events attack, duplicate delivery (prompt 6) | `npm test` | 41 files, 767 tests passed | 2026-12-22 |
| Claude Code sign-in fix (loopback redirect, any port) | `npm test` | 42 files, 771 tests passed | 2026-12-22 |
| Events declared both ways (standard extension + ChatGPT's top-level `events`), subscribe logging, Workers Logs | `npm test` | 42 files, 772 tests passed | 2026-12-22 |

## Practice

Practice: not done yet

## Reflection

- What I learned: An event is only trustworthy if it's saved in the same transaction as the thing it announces. That's the outbox: the order and its event commit together, the queue only sends what already committed, and the relay picks up anything the queue missed. Delivery is always "at least once", so the event ID has to stop duplicates at every layer. The biggest lesson came from testing: a server can't push anything into a chat on its own. It can only deliver to a client that subscribed. Claude Code subscribed by poll and told me about Sara's order without me asking; ChatGPT never subscribed, so Omar's event was published with `sent: 0` and sat in the outbox until I asked "anything new?". That's why the `list_recent_events` fallback isn't optional yet.
- What was hard, and how I got past it: Two things looked like my mistakes and weren't. First, Claude Code's sign-in kept saying "Your sign-in has expired". We checked the registered apps in D1 and saw Claude Code registers `http://localhost/callback` without a port but signs in from a random port; our consent page compared the address exactly. We fixed that one check (any port on localhost, as RFC 8252 says), kept everything else exact, and added a test. Second, ChatGPT kept saying its subscription "returned a 404". I couldn't tell whose 404 it was until we turned on Workers Logs: they showed ChatGPT calling `events/list` but never `events/subscribe`, so the 404 was ChatGPT's own service, not our server. Reading the logs, not guessing, is what got me past both. Setting `BETTER_AUTH_SECRET` before the first deploy was a smaller one: `cf workers secrets update` can't add a secret to a Worker that doesn't exist yet, so I passed it in a file outside the repo and deleted it afterwards.
- What I will learn next on my own: I'll keep checking when ChatGPT and Claude support MCP Events in their desktop apps and normal chats (the client support matrix and their docs), and test webhook delivery from ChatGPT once subscriptions work there.
