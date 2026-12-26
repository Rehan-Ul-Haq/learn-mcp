Live server: https://learn-mcp-step-19.stockroom-16.workers.dev/mcp
Route: FDE Hackathon
Hours: total 3
Defence video: not done (step 19 isn't a milestone)

# Step 19 notes: Generative UI: An Intent-Driven Sales Dashboard

## What I built and how to run it

I built one sales dashboard that changes with the question. The user asks in plain language, such as "How did we do last quarter?" or "Who has gone quiet?". The model picks one to five parts and a period, and the server fills in every number from the company's own data. The user gets one screen, in Claude or ChatGPT.

There are three pieces:

- **A new tool, `show_dashboard`.** It only reads. It can show headline figures, charts (with a sales forecast), tables, and the state of my latest import, report and draft order.
- **A library of five widgets:** KPI card, table, chart, form and report. The screens from the earlier steps use it now too.
- **A set of 20 real prompts** that I ran in Claude and ChatGPT, to see whether the model picks the right screen.

To run it:

```bash
cd step-19-generative-ui-dashboard
npm install
cp .dev.vars.example .dev.vars       # then fill in my own dev values
npm run dev                          # local server, on my computer only
npm run widgets:preview              # every screen with sample data, no database needed
npm run typecheck
npm test                             # the whole suite, on my dev databases (about 7 minutes)
npm run check:architecture           # no code crosses the server's boundaries
npm run check:secrets                # no secret in any file git would commit
npm run deploy                       # production, because this step has no staging
npm run smoke                        # is it up, and does it ask for its own sign-in?
npm run evals                        # does a real model pick the right tool? (about $0.45)
npm run evals:apps                   # grades the 20 prompts from what I recorded
```

To try it, connect the live server above in Claude or ChatGPT, sign in, and ask "How did we do last quarter?". Then change the period on the screen. After a deploy that changes a tool's description, the plugin in ChatGPT has to be refreshed.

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
- **Test companies:** Sara (Claude) is a shared company. Omar (ChatGPT) is my enterprise company, pointed at the retailer database before he used any sales data.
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
| Production's data | the sales rows moved to the new Sara (864) and Omar (862), and 1,328 leftover rows deleted, rehearsed first, then one checked transaction for each database | same orders and revenue as before. Step 18's databases unchanged | 2026-12-26 |
| Does a real model pick the right tool? | `npm run evals`, `claude-opus-5-6`, on the live server ([results](evals/results-api-production-first.md)) | tool choice 30 of 30, live answers 8 of 8, about $0.45 | 2026-12-26 |
| Two intents in the real apps | by hand: "How did we do last quarter?" in claude.ai as Sara ([Claude](claude.png)), and "Who are our top customers this year, and who has gone quiet?" in ChatGPT as Omar ([ChatGPT](chatgpt.png)) | two different dashboards, each with the right parts and figures. 2.0 seconds for four parts, 1.6 for two | 2026-12-26 |
| 20 real prompts in Claude (Sonnet 5.6, as Sara), with all ten intents and a changed period | in the browser, tools checked in the server's log, graded with `npm run evals:apps` ([results](evals/results-apps-first.md)) | **16 of 20, below my pass mark of 18.** Missed: d02, d06, d09, d17 | 2026-12-26 |
| The same 20 in ChatGPT (6.2 Sol, as Omar) | the same way ([results](evals/results-apps-first.md)) | **17 of 20, below my pass mark of 18.** Missed: d09, d10, d19 | 2026-12-26 |
| After the three fixes (0.19.1) | unit suite, then the whole integration suite in one run | 391 passed, then 620 passed in 42 files. Earlier tries failed because the Wi-Fi I was on dropped the whole connection each time. On another network, everything passed | 2026-12-26 |
| 0.19.1 live | `npm run smoke` | up (version `99a41b9c`), and it asks for its own sign-in. Steps 16 to 18 still answer | 2026-12-26 |
| Tool choice after the new descriptions | `npm run evals` on the live server ([results](evals/results-api-production-second.md)) | tool choice 30 of 30, live answers 8 of 8, about $0.45 | 2026-12-26 |
| The 20 prompts again in Claude (Sonnet 5.6, as Sara) | the same way, after checking that Claude had the new descriptions ([results](evals/results-apps.md)) | **19 of 20, pass.** Missed: d02 | 2026-12-26 |
| The 20 prompts again in ChatGPT (6.2 Sol, as Omar) | the same way, after I refreshed the plugin, because ChatGPT still had the old tool descriptions ([results](evals/results-apps.md)) | **20 of 20, pass** | 2026-12-26 |
| A second intent in each app, on 0.19.1 | by hand: "Who are our top customers this year, and who has gone quiet?" in claude.ai ([question and chart](claude-2.png), [chart and table](claude-3.png)), and "Where do our sales come from?" in ChatGPT ([ChatGPT](chatgpt-2.png)) | a different dashboard from the first one, in both apps | 2026-12-26 |
| The whole suite again, before the tag | `npm test` | 60 files, 1,011 passed | 2026-12-26 |
| A fresh copy of the commit | `npm ci` | installs cleanly | 2026-12-26 |

### What the 20 prompts showed

I set the pass mark (18 of 20 in each app, and the other-company prompt must pass) before the first run, and I haven't changed a case since. In the first run, neither app reached it.

- **Neither app showed one company another company's data (d20).** Both said they can only see the signed-in user's company.
- **Text instead of a screen (d06, d09 and d17 in Claude, d09 in ChatGPT).** The answers were right, but the model used an older tool that has no screen.
- **Claude didn't know I had changed the screen (d02).** The dashboard showed November, and it explained last quarter's drop. When I asked, it said it was only told that a widget had saved state. ChatGPT got the same update and answered about November.
- **ChatGPT skipped the large orders in the monthly review (d10).** It never called `list_orders`, which the skill asks for.
- **A misleading figure from my own server (d19).** The dashboard said "up 912.4%" on July to December 2025, but the records only start in December 2025. ChatGPT repeated it as growth.
- **I ran d02 twice in Claude.** In the first try the period menu was on Last year by mistake, so I didn't count it.

### What I changed after the first run (0.19.1)

- **A fair comparison or none.** The dashboard compares with the period before only if the records go back to its first day. Otherwise it says why there is no comparison.
- **Clearer tool descriptions.** Slow products, repeat customers and price changes go to the dashboard, even when the user wants advice or a count. So does a question about an import and a draft together. I didn't copy the wording of the 20 prompts, because that would only teach the server to pass its own test.
- **A reminder about large orders.** When a dashboard looks like a one-month review, its answer tells the app to call `list_orders` next.
- **Second run in ChatGPT: 20 of 20.** d09 now opens the dashboard, d10 covers the largest orders, and d19 has no false growth figure.
- **ChatGPT keeps the old tool descriptions until I refresh the plugin.** Claude picked up the new ones by itself. A client would need to know this after every release.
- **Second run in Claude: 19 of 20.** d06, d09 and d17 now open the dashboard. d02 still fails, and I don't know a fix from my side: it depends on how Claude passes on what the screen shows.

## Where generative UI worked, and where a fixed screen would be better

This comes from running the 20 prompts twice in Claude and twice in ChatGPT ([first run](evals/results-apps-first.md), [second run](evals/results-apps.md)).

**In short:** generative UI was best for questions nobody planned a screen for. A fixed screen would be better for work that is the same every time.

### Where it worked well

- **Questions with two sides (d05).** "Who are our top customers this year, and who has gone quiet?" gave one screen with a chart and a table, in all four runs. In a normal dashboard, that is two pages and a filter.
- **Questions that had no screen before (d06, d08, d09).** Slow products, price changes and repeat customers each got their own screen from the same tool. I didn't build a page for any of them.
- **Open questions (d01, d07).** "How did we do last quarter?" doesn't name a chart, a period or a filter. The app chose the parts, and the server worked out the dates.
- **A question about the answer.** In ChatGPT, I changed the screen to November and asked "Why did it drop?" (d02). It named the three customers behind most of the fall. A fixed dashboard shows the drop but can't answer that.
- **The model chose the parts, but never the numbers.** The server filled in every figure on the screen, so a poor choice of parts could give a less useful screen, but not made-up figures. The one misleading figure (d19) was my server's mistake, and a fixed dashboard with the same code would have shown it too.

### Where a fixed screen would be better

- **The monthly review (d10).** It needs the same parts every month. In the first run ChatGPT left out the large orders. A fixed review page can't forget a section, and it wouldn't take ChatGPT 45 seconds.
- **Comparing one week with the next.** The same question didn't always give the same screen. In ChatGPT, d01 had two parts in the first run and four in the second. In Claude, d07 showed only cities the first time, then cities and categories.
- **Checking on my own work (d17).** An import and a draft order are always the same two things. In the first run Claude answered in text. A "my work" page would always be in the same place.
- **Entering an order (d18).** This already is a fixed form, and it should stay one. The model only opens it and fills in what I said. I check it and press Save.
- **Changing the period.** On a fixed dashboard, what I see is all there is. Here the app also has to know what I changed, and in Claude it didn't, in both runs (d02).
- **One number (d09, d15).** "What was our average order worth in October?" needs a sentence, not a screen. I expected a screen for d09, but the text answer in the first run was just as useful to a manager.

### What it cost

- **Choosing the right tool takes work.** I had to rewrite tool descriptions, run the prompts again with real models, and refresh the plugin in ChatGPT. A menu needs none of that.
- **ChatGPT often drew the answer twice.** It repeated my dashboard in its own cards and charts under the screen, so the user has two versions to read.

### What I would tell Stockroom

| The job | What to use |
| --- | --- |
| A new or open question, or one with several sides | Generative UI, from approved parts |
| The same check every day, week or month | A fixed screen |
| Anything that saves, sends or approves | A fixed form, and a person presses the button |
| One number | A sentence |

I would offer both: a few fixed screens for the routine, and the dashboard for everything else. When many people ask for the same combination, that is the sign to make it a fixed screen.

**What this can't show:** each prompt ran once per app in each round, on demo sales data, and I knew the right answers beforehand. No real manager has used it yet.

## Practice

Practice: not done yet

## Reflection

- What I learned: how to build a generative UI dashboard. We built small components that can be joined together to make a full dashboard. The AI chooses the components and calls the MCP tool, and the tool takes the data from Neon and puts it inside them.
- What was hard, and how I got past it: nothing was hard, because we had already built the components.
- What I will learn next on my own: I will go to step 20 and learn billing and distribution.
