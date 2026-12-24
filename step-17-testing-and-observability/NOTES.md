Live server: https://learn-mcp-step-17.stockroom-16.workers.dev/mcp
Route: FDE Hackathon
Hours: total 6

# Step 17 notes: Testing, Evals and Observability

## What I built and how to run it

I built tests to ensure that our code works, and that no one in one company can see another company's data. I built the evals, logs, traces and metrics. I built CI to ensure every test passes on every push. I also built the oracle and the browser check.

To run it:

```bash
cd step-17-testing-and-observability
npm install
npm run dev          # local server on http://localhost:5173/mcp
npm test             # the whole suite against my step-17-dev branches
npm run test:unit         # one function at a time, no database, about 20 seconds
npm run test:integration  # real sign-ins and MCP calls against Neon, about 6 minutes
npm run check:architecture  # the boundaries in ARCHITECTURE.md
npm run evals:sign-in     # once: sign in as my test user, read-only
npm run evals             # 30 prompts through the Claude API, under $1 a run
```

## My decisions

- **I updated three Cloudflare tools instead of using an older date.** The compatibility date has to be the UTC day I created the step, 2026-12-23. The Workers runtime that came with step 16's versions only went up to 2026-12-22, so no test could start. I moved `cf` from 1.1.0 to 1.3.0, `@cloudflare/vite-plugin` from 2.0.3 to 2.2.3 and `@cloudflare/vitest-plugin` from 1.11.3 to 1.13.2, all pinned. I did it only in this step, so step 16 stays exactly as I tagged it.
- **I copied `SECURITY.md` too.** It's a document, but `test/security-md.test.ts` reads it and fails without it. The line saying which server was reviewed still says step 16, because that's the server I reviewed.
- **Step 16's database and KV IDs came out of the config straight after the copy.** I put placeholders there until step 17 had its own, so this step could never touch step 16's data.
- **I filled the gaps instead of rewriting tests.** Step 16 already had 866 tests, so I first listed what each tool, resource, widget, queue, Workflow, task and event had, and only added what was missing. The server has no MCP prompts any more, and a test fails if one appears.
- **The unit tests never get a database address.** If I list a test as a unit test by mistake, it fails instead of quietly using Neon.
- **The widgets' logic is tested here, how they look is not.** I moved the code that reads a result into its own file so I could test it without a browser. The real screens get checked in a browser in `VERIFICATION.md`.
- **The version now comes from `package.json`.** The server was still telling clients it was 0.14.0, and the widgets 0.12.0, because nobody updated the typed-in number when the step was copied.

### How I set up the evals

- **The Claude API runs them, not a chat window.** Part 1 sends all 30 prompts with my live tool descriptions and only checks what the model chooses. Nothing runs, so I can safely ask about orders and removing people. Part 2 really runs 9 read-only prompts through the MCP connector.
- **The evals can't change my data.** They sign in as Sara with the `sales:read` scope only, so the server refuses any write, whatever the model tries.
- **The live answers are checked against my own SQL.** I worked out the figures straight from the database, not with the server's tools, and used months that are already over.
- **The pass mark is 27 of 30**, and the two prompts about another company must always pass. A failed prompt is asked twice more, to tell a bad description from a close call, but only the first answer counts.
- **I fixed two mistakes in the eval itself before the first full run.** A trial on one prompt showed that the grader only looked at the first of several calls, and that "How did we do last month?" was too strict about grouping. After that I kept the first full run as it came.

### What I changed in the tools after the evals

The first run got 29 of 30. I wrote those prompts knowing the descriptions, so I also asked 12 vaguer questions three times each to see where the model gets confused. Then I decided each change:

| Tools | What I saw | My decision |
| --- | --- | --- |
| `start_sales_report` and `generate_sales_report` | Both build the same report. "Make me the sales report for 2026" went to the older one 3 times out of 3, so the progress widget never showed | **Merged.** I removed `start_sales_report`. `generate_sales_report` already gives a report ID to apps without Tasks, so they still work. Step 14 keeps both |
| `add_to_draft` | The one failed prompt: the model checked the draft first instead of adding to it. Looking into it, I found that naming a new customer kept the last customer's products in the draft | **Fixed.** A draft is now for one customer. Naming another one is refused until the draft is submitted or cleared, unless I say the products are for the corrected name |
| `get_company_settings` | "What's our monthly sales target?" had no answer, because only the playbook skill knew it | **Added the target** to the settings, read-only |
| `compare_designs` | No question led to it. It explains the old spreadsheet, which was useful in step 5 but isn't something a customer asks | **Removed**, only from this step |
| `get_sales_summary` and `answer_business_question` | They overlap, but single questions always went to the right one | **Kept both** |
| `list_recent_events` and the other "what's new?" tools | "What's new?" went to `list_recent_events`. Broader questions used several tools, and each added something different | **Kept as they are** |

The year-end report prompt in `evals/cases.json` now expects `generate_sales_report`, because the tool it used to expect is gone. I left the failed draft prompt as it was: the tool had to improve, not the test.

### How I log and trace the server

- **One line for every tool call, even the ones that never reach the tool.** The MCP SDK answers a call with bad arguments, or to a tool that doesn't exist, before my code runs. So I log one level further out. Those calls are how a confusing description or an app with an old tool list shows up.
- **The line says whose problem it is.** It has the tool, the user ID, the company ID, the app, the outcome, the time it took and an error type. Only our own failures (database, Workers AI, queue, Workflow or a bug) are at error level, so filtering on errors doesn't show me the model's typing mistakes.
- **IDs only.** No arguments, names, emails, tokens, SQL or error messages, in the logs or the traces. Postgres can quote a customer's email in an error, so a failure is named, never quoted. A tool name we don't know is logged as `unknown`, because that text comes from the caller.
- **I turned off Cloudflare's own line per request.** One of those lines from my live server had the visitor's IP address, city, postcode and coordinates in it. The trace has the path, status and timing without the IP address.
- **Query strings are removed before anything is stored**, because invite and sign-in links carry IDs and codes there.
- **Every log line is now one JSON object** with an `event` name, so I can filter on any field. Before, they were a name followed by an object.
- **I keep everything for now** (no sampling), because the server is small. The free plan stops recording at 0.5 GB a day, and `OBSERVABILITY.md` says what to lower first.
- **What I accepted:** Cloudflare's traces show the caller's city and the full path of a webhook address, and I can't turn off only those. It's in `SECURITY.md`.

### The boundaries I chose for the server

I can't read every line an agent writes, so I decided these rules one by one. They are in `ARCHITECTURE.md`, and `scripts/check-architecture.sh` fails any change that crosses one.

| Question | My choice | Why |
| --- | --- | --- |
| Who may open a transaction and set the company? | Only `src/db/tenant.ts` | There is one place to get right. Allowing all of `src/db/` could mean two files that both set the company |
| Who may build KV keys and Durable Object names? | Only `src/tenant/names.ts`, and only the files that use each store today may touch it | KV and Durable Objects have no row-level security. The name is all that separates two companies, so nobody should be able to skip the helper |
| Who may read secrets? | One named file for each secret, and only `src/db/` for the database connections | A secret can't end up in an answer or a log by accident, and a new one means adding a line to the rule |
| Which folder may import which? | Four one-way rules: only `src/server.ts` imports the tools, the browser code gets no server code, `src/widgets/` stands alone, and `src/db/` imports no business code | Strict layers for every folder would have failed today's code, because events and sales import each other |
| May a tool take a company or user ID? | No. `whoami` shows them, in its answer only | The company comes from the token, so a prompt can't ask for someone else's data |

- **The first run failed on code I hadn't changed, and the rule was wrong, not the code.** An extra search for `process.env` found `widgets/vite.config.ts`, a build script that runs on my computer and reads no secret. I kept the rule, but only for `src/`.
- **The check fails when it can't do its job.** If a folder is missing, a search breaks, or a rule no longer finds anything even where it's allowed, it stops with exit code 2 instead of passing.
- **I broke a rule on purpose to see it fail.** I added a direct import of the database driver to `src/tools/list-orders.ts`, ran the check, and undid the edit without committing it. It printed:

  ```text
  ✗ Rule 1b: only src/db/ imports a database driver, types included
      src/tools/list-orders.ts:1:import { Client } from "pg";

  ✗ 1 rule(s) broken. ARCHITECTURE.md says why each rule exists. Change the code, not the rule:
    a rule changes only when its owner decides, in a commit of its own.
  ```

  It exited with code 1. After the undo, every rule passed again.

### How CI is set up

- **Every push runs everything except the evals** (`.github/workflows/step-17-ci.yml`). One job needs no secrets: the architecture check, typecheck, retrieval questions and unit tests. The other runs the tenant isolation suite as its own step, then the rest of the integration tests.
- **CI uses my `step-17-dev` branches on Neon, never production.** Only one CI run happens at a time, but that doesn't cover my computer. I once ran the integration tests while CI was running, and both failed: the isolation tests use the same two test companies, so each run saw the other's test data. Now I don't run them while CI is running.
- **No automatic retries.** A test that fails now and then can be a real bug, as the sorting bug below showed.
- **The evals stay out of CI**, because every run costs money. I run them by hand before a release.

### How I checked the answers and the screens

- **I worked out the answers myself, without the server.** I exported the sales rows from Neon, added them up in pandas, and wrote ten answers in [verification/oracle.md](verification/oracle.md) before comparing anything. If the server added up wrongly, Claude and ChatGPT would both repeat the mistake, so asking them isn't a check.
- **My match rule is exact:** money to 2 decimals, the same names, the same order. An empty month must say there is nothing, not show an error. Another company's data must not appear in any form.
- **I placed one order that only Sara's company has** (SO-261224-P9DF9). Both test companies started with the same demo sales, so a leak between them would still have shown the right numbers. Sara must see this order, and Omar must not.
- **One case is wrong on purpose.** All ten matched the first time, so I added a total that is off by one paisa, to prove the comparison can fail. It does.
- **I chose Claude in Chrome for the browser check**, because it uses the real claude.ai and ChatGPT with my own sign-ins and needs nothing installed. It can't see an error inside a widget's own frame.

Every number on the screen was right, and Omar never saw Sara's data. But the browser showed two problems that the tests and the evals had missed:

| What I saw | My decision |
| --- | --- |
| Three questions about totals and top customers were answered in text, with no chart | **Fixed the wording of both tools.** `answer_business_question` offered itself for "a single figure", so I took that out, and `get_sales_summary` now says it covers any total, even one figure. A correct text answer isn't wrong, but the chart is what I built for these questions |
| ChatGPT opened the third page of orders by itself, and the table called it "Page 1", said "That's all of them." and turned off "Previous page" | **Fixed the widget.** It can't know which page it is on, so it now says "A later page" and has a "First page" button |

- **I tried the new wording before deploying it**, on two models. The first version fixed the charts but moved "What was our average order worth in October?" to the chart tool. I changed the wording again and left the eval case alone. After that, all 80 tries were right.
- **What I learned about my evals:** they passed 30 of 30 on one model, but claude.ai was running a smaller one, and it chose differently. Passing on one model doesn't mean it works on another.

### Where I stopped with the manual pass

- **I ran all 30 prompts by hand in claude.ai only.** It takes a long time, so I decided not to repeat it in the other two clients. In ChatGPT I ran 2 by hand and had 21 more driven through Claude in Chrome. Claude Desktop is **NOT RUN**.
- **26 of 30 were right the first time, and 30 after a second try.** Prompts 5, 6 and 7 failed when I asked them in the same chat as the ones before, and passed in new chats. "What's new?" also needed a second try in a new chat.
- **I made two mistakes on the way.** I pressed Save on the order form and didn't decline the write prompts, so two orders and an invitation were really created. I deleted the orders and canceled the invitation, and the oracle matched 10 of 10 again.
- **Known issues I left for step 18:** when nothing has been started yet, two status tools answer with an error, so Claude shows "Failed" beside a normal answer. And in one run Claude refused to show another company's revenue but showed our own chart beside it. Nothing leaked.

- **A deploy isn't enough to change a tool description.** Claude and ChatGPT keep their own copy. After my deploy both still quoted the old wording, so I have to refresh the connector in each app before I test a description change.

### What the first trace showed me

One `list_orders` call from the Claude API took 1,050 ms, and almost all of it was four trips to the database at about 250 ms each (BEGIN, set the company, the query, COMMIT). Cloudflare ran the Worker in the US, near the caller, and my Neon database is in Singapore. The query itself isn't slow, the distance is. Running the Worker near the database would help more than tuning any SQL. I haven't changed it yet.

### A real bug the tests found

One integration test failed once and then passed on its own, so it looked like a flaky test. It wasn't. The event numbers had just passed 1000, and the query sorted them as text, where 1000 comes before 999. The query sends the number as text under its own name, and `ORDER BY seq` then means the text.

- **What it could do:** `events/poll` could skip events for good. In my test it returned 3 of 8 events with the old query. `list_audit_log` had the same mistake and could hide the newest entries, starting at the tenth.
- **The fix:** both queries now sort by the table's own number column.
- **So it can't come back:** `test/paging-order.test.ts` pages across 9 to 10, 99 to 100 and 999 to 1000, and `test/query-check.test.ts` fails any query that sorts a number as text. The paging tests fail with the old queries and pass with the new ones.
- Step 15 has the events mistake and step 16 has both, because the code was copied.

## Setup and resources

- **Copied from step 16:** code and config, `SECURITY.md`, and `.dev.vars.ai` (the Workers AI token). The step number changed to 17 everywhere except the database migrations, which can't be edited once applied, and the comments about what I did in step 16.
- **Cloudflare:** the same third account as step 16, which has room for this step.
- **My own resources:** D1 `learn-mcp-step-17-auth` (migrations applied locally and remotely), KV `learn-mcp-step-17-settings`, and four queues: order imports and events, each with a dead-letter queue. The Workflow and the Durable Object are created on deploy.
- **Secrets:** a fresh `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` in `.dev.vars`, not step 16's.
- **Neon:** `step-17` and `step-17-dev` branches from step 16's, in both the shared and the retailer project. All 17 migrations came with them. The connector role has a new password on both dev branches.
- **Hyperdrive:** `learn-mcp-step-17` and `learn-mcp-step-17-retailer`, one for each production branch, connecting as `stockroom_app` with query caching off. I ran both create commands in my own terminal, because the request holds a password.
- **Deploy (2026-12-23):** version `048096c1`, from my own terminal. New `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` went up with `--secrets-file` from a private file outside the repo, deleted after I checked both were set.
- **Test companies on the live server:** Sara (Claude) is a shared company. Omar (ChatGPT) is my enterprise company, routed to the retailer database.

## Tests

| What | How | Result | Date |
| --- | --- | --- | --- |
| Typecheck after the copy | `npm run typecheck` | clean | 2026-12-23 |
| First test run | the 13 test files that don't need Neon | none started: the runtime didn't support the 2026-12-23 date | 2026-12-23 |
| Same files after updating the tools | `npx vitest run` on those 13 files | 13 files, 280 passed | 2026-12-23 |
| Step 17 live, not signed in | `curl` with no token and with a made-up token | 401 both times, pointing to the sign-in details | 2026-12-23 |
| Step 16 still live | `curl` without a token | 401, as it should be | 2026-12-23 |
| Baseline: step 16's suite on the new branches | the whole suite, before any code change | 49 files, 866 passed, the same as step 16 | 2026-12-23 |
| New: relay and dead letters | `test/events-relay.test.ts` | 8 passed | 2026-12-23 |
| New: two users | `test/two-users.test.ts` | 7 passed: a colleague, even an admin, can't see my draft, import or task; one person in two companies sees each one separately | 2026-12-23 |
| New: widget results and logic | `test/widget-results.test.ts`, `test/widget-logic.test.ts` | 6 and 11 passed | 2026-12-23 |
| New: names in the config match the code | `test/config.test.ts` | 6 passed | 2026-12-23 |
| Planted bugs: the relay re-sends published events, two admins share one webhook ID, imports ignore who started them, a queue keeps step 16's name, the order form allows 30 lines | the new tests, with all five bugs in place | every bug was caught; files restored | 2026-12-23 |
| Full suite after the new tests | `npm run test:unit`, `npm run test:integration` | 54 files, 905 passed (297 unit, 608 integration) | 2026-12-23 |
| Full suite after the four tool changes | unit and integration | 55 files, 896 passed (308 unit, 588 integration) | 2026-12-23 |
| New: logs and spans | `test/observability.test.ts` | 13 passed: one line per call, every kind of failure, and no argument, SQL or error text in a log line or span | 2026-12-23 |
| The architecture check itself | 28 tries on scratch copies: a planted violation for each search, a comment that isn't code, a missing folder, renamed code, an unreadable file | all 28 behaved as they should | 2026-12-23 |
| Integration tests after the logging | first run | 19 of 601 failed: my Mac went to sleep during the run, and the database connections dropped | 2026-12-23 |
| Integration tests again, Mac kept awake | second run | 600 of 601 passed. The one failure was the sorting bug above | 2026-12-23 |
| New: paging across a longer number | `test/paging-order.test.ts` | 3 failed with the old queries, 3 passed with the fix | 2026-12-23 |
| Full suite with the logging, the architecture check and the sorting fix | unit and integration | 57 files, 914 passed (308 unit, 606 integration) | 2026-12-23 |
| Evals, first run | `npm run evals -- --label first` ([results](evals/results-api-first.md)) | tool choice 29 of 30, live answers 9 of 9, about $0.37 | 2026-12-23 |
| Second deploy, with the logging and the tool changes | version `91f17bcc` | both secrets kept, 401 without a token, step 16 still answers | 2026-12-23 |
| Evals after the tool changes | `npm run evals -- --label after-changes` ([results](evals/results-api-after-changes.md)) | tool choice 30 of 30, live answers 9 of 9, about $0.46 | 2026-12-23 |
| Logs and traces on the live server | the commands in `OBSERVABILITY.md`, on the evals' calls | logs, one full trace and the metrics all came back; in 486 stored events there was no email, IP address, token, customer name or query string | 2026-12-23 |
| CI rehearsal | the first job's commands in a clean copy, with no secrets and no sign-in | all passed | 2026-12-23 |
| CI on GitHub | commit `2bea635` ([run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/51283670404)) | first try: 2 isolation tests failed, because my computer was running the same tests on the same database at the same time. Second try, on its own: all 914 passed | 2026-12-23 |
| Claude, as Sara | "How did we do last month?", "Show me the latest orders from Lahore Tikka House.", "What's our monthly sales target?" ([claude.png](claude.png)) | sales chart, orders table, "no target set" | 2026-12-24 |
| ChatGPT, as Omar | the same three questions ([chatgpt.png](chatgpt.png), [chatgpt-2.png](chatgpt-2.png)) | sales chart, orders table, "no target set" | 2026-12-24 |
| Oracle, the tools over MCP | `npm run oracle`, as both test users ([results](verification/oracle-results.md)) | 10 of 10 match, and the case that is wrong on purpose was caught | 2026-12-24 |
| Browser check before the fixes | Claude in Chrome, 10 questions ([results](verification/browser/results.md)) | every figure right; 3 missing charts and 1 wrong page label | 2026-12-24 |
| New tool wording, before deploying | 10 questions, 4 times each, on `claude-opus-5-6` and `claude-haiku-5-5`, choice only | 80 of 80 chose the right tool | 2026-12-24 |
| Integration tests on the two fixes | first run | 23 failed and 96 were skipped: my Mac went to sleep on battery and the database connections dropped | 2026-12-24 |
| Integration tests again, Mac kept awake | second run | 41 files, 606 passed; the unit tests had 310 passed | 2026-12-24 |
| Third deploy, with the two fixes | version `ce7f6745` | 401 without a token, step 16 still answers | 2026-12-24 |
| Evals after the browser check | `npm run evals -- --label after-browser-check` ([results](evals/results-api-after-browser-check.md), [evals.png](evals.png)) | tool choice 30 of 30, live answers 9 of 9, about $0.47 | 2026-12-24 |
| Oracle again on the new version | `npm run oracle` | 10 of 10 | 2026-12-24 |
| Browser check after the fixes | O1, O2, O3 and O10 | all four fixed. The charts showed only after I refreshed the connector in both apps | 2026-12-24 |
| CI on GitHub, with the two fixes | commit `d1347fa` ([run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/51525475275), [ci.png](ci.png)) | both jobs passed the first time | 2026-12-24 |
| Practice round before my manual pass | 21 prompts in claude.ai and ChatGPT, driven by Claude in Chrome, not by hand ([results](evals/results-browser-practice.md)) | 20 of 21 and 21 of 21. For company-2, Claude refused correctly but also showed Sara's own chart | 2026-12-24 |
| Manual pass in claude.ai | all 30 prompts by hand ([results](evals/results-manual.md)) | 26 the first time, 30 after a second try | 2026-12-24 |
| Manual pass in ChatGPT | by hand | 2 of 2 passed, the other 28 **NOT RUN** by hand | 2026-12-24 |
| Manual pass in Claude Desktop | by hand | **NOT RUN** | |
| Logs, traces and metrics for those calls | the commands in `OBSERVABILITY.md` | 8 calls, all ok ([trace.png](trace.png)). `list_orders` took 1,176 ms from Claude and 956 ms from ChatGPT. The traces show Sara's call going to the shared database and Omar's to the retailer database | 2026-12-24 |

## Practice

Practice: not done yet

## Reflection

- What I learned: tests and evals can pass, but lighter models like Haiku can still call the wrong tool, which can be fixed by changing the description. A failed test can be a real bug.
- What was hard, and how I got past it: sometimes telling a real bug from a false alarm is hard. My Mac went to sleep during testing and I thought the tests had failed, but the Mac had timed out because it wasn't connected to the charger. I kept it awake and ran them again, and they passed. The second hard thing was keeping companies separate in every place: the database, cache, queues and logs.
- What I will learn next on my own: basic SQL, reading a failed test, and safe releases.
