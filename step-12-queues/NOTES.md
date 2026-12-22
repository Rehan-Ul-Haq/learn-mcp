Live server: https://learn-mcp-step-12.rehan-panaversity.workers.dev/mcp
Route: FDE Hackathon
Hours: total (to fill in)
Defence video: not done (step 12 isn't a milestone)

# Step 12 notes: Background work with Queues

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
- **Sample import:** `samples/sample-import.csv`, 18 rows in 13 orders: 7 good orders (11 rows, one of them from 2025) and 6 bad ones (7 rows): an unknown product, quantity `12x`, a date in 2027, 2026-02-30, an unknown customer, and a product twice in one order.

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

## Queue or Workflow?

A queue suits this import because it is many independent pieces of work: each batch of orders can be saved on its own, in any order, and retried on its own. A Workflow (step 13) suits one job with ordered steps, waits and a status to check, such as "build a report, wait for a manager's approval, then send it".

## When clients support file uploads

Today the CSV travels as text in the tool call, so it passes through the model and has to stay small. With MCP's File Uploads extension, `bulk_import_orders` would instead return an upload target, a pre-signed URL to Cloudflare R2 under an `org:<orgId>:imports/<importId>.csv` key. The client would send the file there directly, and the tool (or the R2 event) would then read it and queue the batches as now. The limits could grow, and the rows would never enter the model's context.

## Tenant isolation

- Every message carries the tenant envelope (company, user, request ID) and no role or database: the consumer looks both up again in D1 before every order.
- The import must belong to the envelope's company and user. Row-level security hides other companies' imports, so a message naming another company's import finds nothing and writes nothing.
- `get_import_status` shows only the caller's own imports (company from the token, `started_by` = the verified user).

## Tests

(to fill in after the test run)

## Practice

## Reflection
