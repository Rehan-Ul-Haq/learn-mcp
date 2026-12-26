Live server: https://learn-mcp-step-19.stockroom-16.workers.dev/mcp
Route: FDE Hackathon
Hours: total ___
Defence video: ___

# Step 19 notes: Generative UI: An Intent-Driven Sales Dashboard

## What I built and how to run it

(to write)

## My decisions

- **Dev and production only, no staging.** My third Cloudflare account has room for one more deployed Worker on the free plan: this step takes it to 10 of 10 Hyperdrive configs and 5 of 5 scheduled triggers. The staging setup is still in the code with placeholder IDs, ready for step 20.
- **`npm run deploy` means production here**, and the smoke check, the evals and the oracle use production unless I say otherwise. In step 18 they meant staging.
- **Step 18's evidence stayed in step 18.** I copied the code, `SECURITY.md`, `ARCHITECTURE.md`, `OBSERVABILITY.md`, `REVIEW.md`, the eval cases and the oracle, but not the screenshots, the results, the release record or `VERIFICATION.md`.
- **Step 18's IDs came out straight after the copy**, so this step could never touch step 18's data.
- **Step 18's CI now runs only when step 18 changes.** Before, every push for this step would have deployed step 18's staging again and paid for its evals.

### The dashboard design

- **One composed dashboard, not several separate widgets.** The model picks one to five approved parts and a period, and the server fills in every number. The design and the ten intents are in [plan.md](plan.md).
- **The forecast is a simple projection**, labelled as one: the average of the three latest complete months before the period.
- **I checked the plan against prompt 3 before building**, and it didn't fully match. It had a sixth widget the prompt never asked for, only a piece of a form, and no descriptions for the model. All three were corrected first.

### The widget library

- **Five widgets in `widgets/library/`:** KPI card, table, chart, form and report. They all take the same basic props (title, note, empty, busy, controls) and share one theme.
- **The four screens from the earlier steps are built from them now.** They call the same tools as before.
- **What each widget is for is written once, in `src/widgets/catalog.ts`:** what it shows, when to use it, and which other one to use instead. The model only sees tool definitions, so the dashboard tool will carry this text.
- **Charts are drawn at the real width of the screen.** Before, one drawing was scaled down, and its labels were too small to read on a phone.

### The dashboard tool and the skill

- **One new tool, `show_dashboard`.** The model sends which parts and which period. It can't send a title, a number or page code, because there is no field for them.
- **The server works out the dates.** The model says "last quarter", and the server decides which days that is and shows them.
- **No new SQL.** Every figure comes from queries the other tools already use, so the dashboard can't disagree with them.
- **Quiet customers are found from every order so far**, not only the chosen period. Inside one month, nobody could have been quiet for 60 days.
- **An unfinished month is compared with the same number of days** of the month before.
- **The monthly review uses one dashboard instead of three charts.** The change from the month before now comes from the server, so the model no longer calculates it.
- **After a click, the screen tells the model what it shows now.** The sales chart and the orders table do this too.
- **Four eval cases changed, because the design did:** `sales-1`, `sales-5`, `sales-6` and `sales-8` now expect the dashboard. `sales-1` is no longer checked live: "last month" now follows the server's real date, so its fixed figure would be wrong in January.

## Setup and resources

- **Cloudflare:** the same third account as steps 16 to 18.
- **My own resources:** D1 `learn-mcp-step-19-auth` (migrations applied locally and remotely), KV `learn-mcp-step-19-settings`, and four queues: order imports and events, each with a dead-letter queue. The Workflow and the Durable Object are created on deploy.
- **Secrets:** a fresh `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` in `.dev.vars`, not step 18's.
- **Neon:** `step-19` and `step-19-dev` branches from step 18's, in both the shared and the retailer project. All 17 migrations came with them. The connector role has a new password on both dev branches.
- **Hyperdrive:** two configs, shared and retailer, connecting as `stockroom_app` with query caching off. I ran the create commands in my own terminal, because each request holds a password.
- **First deploy (2026-12-26):** with two new secrets from a private file outside the repo, deleted straight after.

## Tests

| What | How | Result | Date |
| --- | --- | --- | --- |
| Typecheck after the copy | `npm run typecheck` | clean | 2026-12-25 |
| Architecture check | `npm run check:architecture` | every rule holds | 2026-12-25 |
| Unit tests | `npm run test:unit` | first run: 1 of 319 failed, the test that said `npm run deploy` means staging. Updated for this step, then 16 files, 319 passed, the same as step 18 | 2026-12-25 |
| Retrieval questions | `npm run eval:retrieval` | 10 of 10 found, 2 of 2 abstained | 2026-12-25 |
| Secrets check | `npm run check:secrets` | nothing found | 2026-12-25 |
| Widget library | `test/widget-library.test.ts`: each widget drawn to HTML, full, empty, busy and with page code in the names | 39 passed | 2026-12-25 |
| Unit tests with the library | `npm run test:unit` | 17 files, 358 passed | 2026-12-25 |
| The screens as an AI app gets them | `test/widgets.test.ts` | 17 passed | 2026-12-25 |
| The screens in a browser | `npm run widgets:preview`, all 15 sample screens, and the gallery in light, dark and phone width | all drawn correctly. Found and fixed: an indented line in the KPI card, chart labels too small on a phone, and a table too close to the figures above it | 2026-12-25 |
| Integration tests on the new branches, before the dashboard | the integration suite, in two halves at the same time | 600 of 606 passed. The other 6 were timeouts and dropped connections. Their files passed when run again on their own (86 of 86) | 2026-12-25 |
| Integration tests with the dashboard | `npm run test:integration`, one run | 42 files, 620 passed. The cross-tenant suite now attacks `show_dashboard` too | 2026-12-25 |
| Unit tests with the dashboard | `npm run test:unit` | 18 files, 387 passed | 2026-12-25 |
| After a last change (tables send only the columns they show) | the 5 test files it touches, and the unit tests | 102 and 387 passed | 2026-12-25 |
| Nine of the ten intents, on the demo company | the calls from [plan.md](plan.md), over MCP on dev | all answered with the planned parts, in 1.2 to 2.6 seconds each. The tenth, the report, has its own tests | 2026-12-25 |
| The dashboard in a browser | `npm run widgets:preview`, six sample dashboards, changing the period, and a change that fails | all drawn correctly | 2026-12-25 |
| Live, not signed in | `npm run smoke`: no token, a made-up token, and the sign-in details | up (version `d7cbec3c`), and it asks for its own sign-in. Steps 16 to 18 still answer | 2026-12-26 |
| Does a real model pick the right parts? | the evals, then Claude and ChatGPT | **NOT RUN**: after the test users have signed up | |

## Practice

Practice: not done yet

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
