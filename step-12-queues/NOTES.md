Live server: https://learn-mcp-step-12.rehan-panaversity.workers.dev/mcp
Route: FDE Hackathon
Hours: total 2
Defence video: not done (step 12 isn't a milestone)

# Step 12 notes: Background work with Queues

## In my words

For long jobs, we can't rely on a simple tool call, because the connection can drop and the Worker instance can change, and nothing stays in a Worker's memory. So the tool puts the work on a Cloudflare queue in chunks and answers at once with an import ID. The queue holds the chunks, and the Worker's consumer saves them one by one, even if the instance changes, because Cloudflare keeps the messages and retries a chunk that fails. The status is kept in Neon, not in the queue, so `get_import_status` can always tell how far the import got.

## What I built and how to run it

In this step my server learned to import a customer's past orders from a CSV in the background. `bulk_import_orders` checks the CSV's shape, records the import, puts the orders on a Cloudflare queue and answers at once with an import ID. The same Worker consumes the queue a batch at a time and saves the orders in Neon; `get_import_status` reports rows done, rows failed with reasons, and whether the import has finished.

### What I built

| Part | What it does |
| --- | --- |
| `db/migrations/0012_order_imports.sql`, `0013_import_row_problem.sql` | `order_imports` (one row per import: who started it, sizes, status) and `order_import_rows` (what happened to every CSV row), both with row-level security forced; 0013 adds the kind of problem to each failed row |
| `src/imports/messages.ts` | One Zod schema for a queue message: the step 7 tenant envelope, the import ID, a batch number and up to 50 rows. It types the producer binding and checks every message the consumer receives |
| `src/imports/csv.ts` | Reads the CSV (quotes, CRLF), checks its header and shape, groups rows into orders by `order_ref`, and packs whole orders into messages |
| `src/imports/consumer.ts` | The queue consumer and the dead-letter consumer |
| `src/imports/store.ts` | The fixed SQL for imports, every statement anchored to the company (`org_id = $1`) |
| `src/tools/bulk-import-orders.ts`, `src/tools/get-import-status.ts` | The two new tools |
| `src/tenant/context.ts` | `loadMembership`, the same D1 read `resolveTenant` does on every request, now shared with the consumer |
| `cloudflare.config.ts` | The `ORDER_IMPORTS` producer binding and two `triggers.queue` consumers |

### How to run it

```bash
cd step-12-queues
npm install
npm run dev                 # local server on http://localhost:5173 (needs .dev.vars)
npm test                    # tests in the Workers runtime, against my step-12-dev branches
npm run typecheck
npm run deploy              # learn-mcp-step-12 on Cloudflare (second account)
npm run db:migrate:all      # Neon migrations on every company database (:production for the live ones)
```

## Step 12 setup (prompt 1)

- **Copied from step 11:** source and config only, with the step number changed to 12 everywhere (Worker name, server name, `BETTER_AUTH_URL`, Hyperdrive names, branch names in comments).
- **My own resources (second Cloudflare account):** Worker `learn-mcp-step-12`, D1 `learn-mcp-step-12-auth` (auth migrations applied, local then remote), KV `learn-mcp-step-12-settings`, Hyperdrive `learn-mcp-step-12` and `learn-mcp-step-12-retailer`, a new `BETTER_AUTH_SECRET`, and the queues `learn-mcp-step-12-order-imports` and `learn-mcp-step-12-order-imports-dlq`. Nothing is shared with step 11.
- **Neon:** `step-12` and `step-12-dev` in the shared project, branched from step 11's, so migrations 0001 to 0011 were already there. The retailer (dedicated) database's `step-12` and `step-12-dev` are in a new Neon project, so they started empty: every migration (0001 to 0013) was run there, and `retailer_test` was seeded for the tests.

- **Deploy (2026-12-22):** version `3a05de21`, to the second Cloudflare account, with a newly generated `BETTER_AUTH_SECRET` uploaded through `--secrets-file` (the file was deleted straight after). The deploy created the `UserState` Durable Object class and attached the Worker as producer for `learn-mcp-step-12-order-imports` and consumer for it and for `learn-mcp-step-12-order-imports-dlq`. Without a token, `/mcp` answers 401 with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`, and a made-up token gets 401 too. Both queues' backlogs were 0 (`npx cf queues metrics get <queue id>`).
- **Seeding (2026-12-22):** step 12's sign-in database is new, so Sara signed up again and got a new company. `npm run db:seed:production -- <companyId>` copied the Indus Traders demo data into it (13 customers, 19 products, 150 orders), and `npm run embed:production -- <companyId>` loaded its three policy documents (15 passages) and embedded its 19 product descriptions with bge-m3. Omar signed up again too (in ChatGPT) and got a new company, which is the enterprise company again: `npm run db:seed:production -- <companyId> HYPERDRIVE_RETAILER` put the same demo data in the retailer production database (and deleted the demo companies there, so it holds only Omar's company), `embed:production` loaded its search data, and a `tenants` row (`enterprise`, `HYPERDRIVE_RETAILER`) in the live D1 routes his company there.
- **Sample import:** `samples/sample-import.csv`, 18 rows in 13 orders: 7 good orders (11 rows, one of them from 2025) and 6 bad ones (7 rows): an unknown product, quantity `12x`, a date in 2027, 2026-02-30, an unknown customer, and a product twice in one order. Imported in Claude.
- **Second sample:** `samples/sample-import-chatgpt.csv`, imported in ChatGPT by Omar, whose company is on the enterprise tier, so this import also shows the queue consumer writing to a company's dedicated database: 16 rows in 12 orders, 6 good orders (9 rows, one from 2024) and 6 bad ones (7 rows): an unknown product, quantity 0, month 13, an unknown customer, one order with two dates, and a date before 2000.

## Queues in my own words (prompt 2)

- **Producer:** the code that puts messages on a queue. Here, `bulk_import_orders` calls `env.ORDER_IMPORTS.sendBatch(...)`.
- **Consumer:** the code Cloudflare calls with the messages, the Worker's `queue()` handler. A queue has only one consumer; my Worker is both producer and consumer.
- **Batching:** messages arrive in groups (here up to 10 messages, or whatever came within 5 seconds), so one call handles many rows.
- **At-least-once delivery:** every message arrives, but sometimes twice, and not always in order. So saving an order must be safe to repeat.
- **Retries:** a message that fails is delivered again later (here 3 more times, waiting 30, 60 then 120 seconds).
- **Dead-letter queue:** where a message goes after its last retry instead of being deleted. Mine has its own consumer, which records the message's rows as failed so the import still finishes.

## My decisions

The first three were my choices when Claude asked (2026-12-22). The rest came out of the plan and the build, and each has a reason I can defend.

### What the import accepts

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| CSV shape | One row per order line, grouped by `order_ref` | Real orders have several lines. Grouping by `order_ref` keeps them as one order, the way the customer's spreadsheet already has them | One row per order: a three-line order would become three orders |
| Old orders: dates | From 2000-01-01 to today (Pakistan time), never in the future | Stockroom's ask is "years of orders". 2000 still catches a typo such as 0225 for 2025 | `create_order`'s 90-day window, which can't import history |
| Old orders: prices | Always today's `list_price`, never a price from the CSV | The CSV passes through the model, and since step 6 the model can never set money. Prices staying in the database keeps that rule | A `unit_price` column: truer history, but it breaks the rule |
| Size limits | 1,000 rows, 200,000 characters, 25 lines per order, 300 characters per field | The CSV travels inside the tool call, so it passes through the model's context and must stay small. 25 lines matches `create_order` | Bigger imports; they wait for file uploads (below) |
| Bad CSV shape vs bad rows | Wrong header or column count: refuse the whole CSV at once. Bad date, quantity, customer or product: a failed row with a reason | A broken shape means the file is wrong, so nothing should be queued. A bad value is one row's problem; the other orders should still be saved | Refusing the whole import for one bad row |

### Who may import

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| Role | Admins only | One call can create up to 1,000 order lines, far more than `create_order`. It also makes the required "demoted mid-import" test meaningful | Any member, like `create_order` |
| When the right is checked | In the tool, and again in the consumer before **every** order | The work runs minutes after the call, and the user may have been removed or demoted since (AGENTS.md, "Authority at run time"). Checking per order, not per batch, stops the import at the very next order | Trusting the role from when the import started |
| After a refusal | The import is marked `refused` with a reason, its remaining rows are recorded as failed, and it stays refused | The user sees why it stopped, the import still reaches "finished", and being made admin again doesn't silently restart it | Leaving the rows pending forever, or restarting |
| What the message carries | The tenant envelope (company, user, request ID), but no role and no database | The role and the database are looked up fresh when the message is handled. A role in the message could be out of date | Putting the role in the message |

### How the queue is used

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| Message size | At most 50 rows, cut between orders | An order travels in one message, so it is saved whole or not at all; 50 rows stays far below the 128 KB message limit | Exactly 50 rows, which could split an order across two messages |
| Record the import first | Write the `order_imports` row, then send the messages | Its status exists before the consumer can start, and the consumer can check that the import really belongs to the company | Sending first: a message could arrive for an import that isn't recorded yet |
| If sending fails | Mark the import `queue_failed`; the consumer skips any message that did get through | No half-imported CSV: the user simply imports it again | Leaving some orders saved and some never queued |
| `maxBatchSize` / `maxBatchTimeout` | 10 messages, 5 seconds (Cloudflare's defaults, written out) | At most 500 rows per call stays well inside a Worker's time limits; a small import starts within 5 seconds | Bigger batches: fewer calls, but longer ones |
| `maxRetries` / backoff | 3 retries (4 tries), waiting 30, 60 then 120 seconds | Long enough for a sleeping Neon compute to wake or a network blip to pass, without leaving an import waiting for long | Retrying at once, which would hit a sleeping database again |
| `maxConcurrency` | 5 | Each consumer call holds Neon connections, and the free compute is small. A cap stops a big import from slowing down people using the chat. Cloudflare suggests leaving it unset; this is a deliberate exception | Unset (Cloudflare's autoscaling) |

### Safe to repeat (idempotent)

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| Idempotency key | (company, import ID, row number), the primary key of `order_import_rows` | Queues deliver at least once. A second delivery finds its rows recorded and saves nothing | A unique order number per CSV row, which would change Stockroom's order numbers |
| One transaction per order | The order and the records of its rows commit together | Two deliveries racing each other can't both commit; the loser rolls back, its order too | One transaction per message: one bad order would undo the good ones |
| After a clash | Go through every step again (role, import status, row checks), up to 3 times | A retry must not skip the checks. Claude found this gap while explaining the consumer and fixed it | Retrying only the save |

### Errors and the dead-letter queue

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| What retries | Only database failures and bugs | Waiting can fix a sleeping database. It can't fix a bad date, an unknown product, a refusal or a forged message, so those are answered at once | Retrying everything, which wastes 4 tries and delays the answer |
| Malformed or mismatched message | Logged (without its contents) and acked; nothing written | Retrying gives the same answer. Logging the contents could put customer data in the logs | Sending it to the dead-letter queue |
| Dead-letter consumer | Records each unrecorded row as failed, "Import this row again", and never overwrites a saved row | The import finishes instead of waiting forever. Without a consumer, Free-plan messages are deleted after 24 hours with no trace | No consumer |
| Summarizing failures | Each failed row stores a kind of problem (13 kinds, such as `unknown_product`) as well as its full reason; `get_import_status` counts rows by kind and shows the first 10 failed rows in full | Each reason names its own order and row, so no two are alike and they can't be counted. Kinds let 300 failures fit in a few lines, and the 10 examples still show the user exactly what to fix | Counting by the full reason text (Claude built that first; it summarized nothing) |

### Names

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| Queue names | `learn-mcp-step-12-order-imports` and `-dlq` | A queue has one consumer. A later step that copied an unnumbered name would take this step's messages while it waits to be graded | Unnumbered names |
| Table names | `order_imports` and `order_import_rows` | They say what they hold and sit together with the order tables | `imports`, the prompt's wording |
| Row numbers | As a spreadsheet shows them (header = row 1) | The user can find "row 7" in their own file | Counting from the first data row |

## Tested in Claude and ChatGPT (2026-12-22)

| | Claude (`claude.png`) | ChatGPT (`chatgpt.png`, `chatgpt-status.png`) |
| --- | --- | --- |
| Signed in as | Sara, admin of Sara's company | Omar, admin of Omar's company |
| Tier and database | shared (shared Neon database) | enterprise (his own retailer database) |
| CSV | `samples/sample-import.csv`, 18 rows, 13 orders | `samples/sample-import-chatgpt.csv`, 16 rows, 12 orders |
| Import ID | `7718eb3f-d537-47aa-bffa-0dbfb88b562d` | `509ead03-4760-44f7-b49a-44ea31712601` |
| Queued, then last row recorded (UTC) | 04:49:15, 04:49:31 (16 s) | 04:52:48, 04:53:27 (39 s: the retailer database is in Singapore) |
| Result | finished: 11 rows done (7 orders), 7 failed, 0 pending | finished: 9 rows done (6 orders), 7 failed, 0 pending |
| Failures, by problem | repeated product (2 rows), unknown product, bad quantity, future date, bad date, unknown customer | mixed order (2 rows), unknown product, bad quantity (0), bad date (month 13), unknown customer, too old (1999) |

Both match what the sample files were built to produce. ChatGPT asked me to confirm before calling `bulk_import_orders` (it writes data); Claude showed the tool call. In Claude, `list_orders` for November 2026 then showed the six November orders from the import next to the existing ones, priced at list price; S-1006 (dated 2025-06-20) is saved but outside that month.

Queue backlogs right after both imports (`npx cf queues metrics get`, 04:53:54 UTC): 0 messages on `learn-mcp-step-12-order-imports` and 0 on the dead-letter queue. Each import was one message, consumed and acked within seconds; nothing reached the dead-letter queue.

## Queue or Workflow?

A queue suits this import because it is many independent pieces of work: each batch of orders can be saved on its own, in any order, and retried on its own. A Workflow (step 13) suits one job with ordered steps, waits and a status to check, such as "build a report, wait for a manager's approval, then send it".

## When clients support file uploads

Today the CSV travels as text in the tool call, so it passes through the model and has to stay small. With MCP's File Uploads extension, `bulk_import_orders` would instead return an upload target, a pre-signed URL to Cloudflare R2 under an `org:<orgId>:imports/<importId>.csv` key. The client would send the file there directly, and the tool (or the R2 event) would then read it and queue the batches as now. The limits could grow, and the rows would never enter the model's context.

## Tenant isolation

- Every message carries the tenant envelope (company, user, request ID) and no role or database: the consumer looks both up again in D1 before every order.
- The import must belong to the envelope's company and user. Row-level security hides other companies' imports, so a message naming another company's import finds nothing and writes nothing.
- `get_import_status` shows only the caller's own imports (company from the token, `started_by` = the verified user).

## Tests

`npm test` (2026-12-22): **34 files, 567 tests, all passed** (about 7½ minutes, against my step-12-dev branches). New in step 12:

| File | Tests | What it proves |
| --- | --- | --- |
| `test/import-csv.test.ts` | 29 | The CSV reader (quotes, CRLF, blank lines, BOM), the header and size limits (1,000 rows yes, 1,001 no; 25 lines per order yes, 26 no), problem rows named by spreadsheet row, orders never split across messages, and every row check with its kind of problem |
| `test/import-consumer.test.ts` | 12 | The same message twice, and two deliveries racing, give one order each; bad orders fail with reasons while good ones are saved; **a user removed after batch 1, or demoted to member, stops the import** (`refused`, nothing written, and re-adding them doesn't restart it); an envelope naming another company's or another user's import writes nothing; the dead-letter consumer fails the leftover rows and leaves saved ones alone; an enterprise company's import lands in its own database; malformed messages are acked without writing; a database failure is retried with backoff |
| `test/bulk-import.test.ts` | 6 | Through real sign-in and a real MCP client: annotations; a member is refused; a wrong header queues nothing; a real import goes through the local queue and consumer, and `get_import_status` reports it finished with its failures summarized; a colleague and another company get the same "no import" answer as an unused ID |
| `test/schema.test.ts` | +7 | The database refuses a failed row without a problem or reason, a saved row with a problem, an unknown problem, and row 1 (the header) |

The existing tests that list every company table or every tool now include the two new tables and tools (role check, query check, grants, cross-tenant attempts, tenant context, data matrix). The query check's rule 2 now allows a line break in `forTenant(ctx`, because a formatter had put `ctx` on its own line; the rule itself is unchanged.

Known leftover: each test run leaves a few `order_imports` and failed-row records on the dev branches (the connector role can't delete them). No orders are created and no test counts these tables.

## Practice

Practice: not done yet (the fifteen questions in the step README; not graded).

## Reflection

- What I learned: For long jobs we can't rely on a simple tool call, because the connection can drop and the worker instance can change. So we use a Cloudflare queue. The work goes in chunks, the worker saves them in the background, and the status stays in Neon, not in the queue.
- What was hard, and how I got past it: I got confused when one client imports and the other checks: are they in the same org or not? Then I understood the company comes from the account I sign in with. Claude was Sara and ChatGPT was Omar, so each one imported its own CSV into its own company.
- What I will learn next on my own: Cloudflare Workflows in step 13, and when to use a Workflow instead of a queue.
