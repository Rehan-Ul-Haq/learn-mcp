Live server: https://learn-mcp-step-14.rehan-panaversity.workers.dev/mcp
Route: FDE Hackathon
Hours: total 2.5
Defence video: not done (step 14 isn't a milestone)

# Step 14 notes: Long-running work with Tasks

## What I built and how to run it

Step 13 built the sales report as a Cloudflare Workflow, followed with my own status tool. Step 14 puts the standard MCP face on it: `generate_sales_report` answers a client that supports the Tasks extension with a task handle, which is the Workflow run's ID, and the client follows it with `tasks/get` until the saved report comes back as the task's result. Clients without Tasks still use `start_sales_report` and `get_report_status`.

| Part | What it does |
| --- | --- |
| `db/migrations/0015_report_periods_and_tasks.sql` | A report covers a period of 1 to 24 months (`period_from`, `period_to`); new statuses `awaiting_confirmation` and `cancelled` (always with a reason); still one report building per user |
| `src/tools/generate-sales-report.ts` | The new tool: a task for Tasks clients, a plain answer otherwise (two-call confirmation for more than 12 months) |
| `src/tasks/extension.ts` | `tasks/get`, `tasks/update`, `tasks/cancel` and the capability, registered like the SDK's own skills extension |
| `src/tasks/report-task.ts` | Pure mapping from a report row (and its run) to a task object |
| `src/reports/workflow.ts` | New steps: measure period (order count, for "page n of N"), wait for size confirmation (`step.waitForEvent`, 24 hours), check confirmation (re-checks the starter's membership) |
| `src/reports/start.ts`, `run.ts`, `period.ts` | Starting a report (shared by both tools), the engine's view of a run, and month arithmetic |
| `widgets/task-status/` | The TaskStatus widget: steps and a page progress bar, then the finished report |

**How to run it** (from `step-14-tasks/`, with `.dev.vars` pointing at my `step-14-dev` branches):

```bash
npm install
npm run db:migrate:all       # Neon migrations on both dev databases (0015 is new)
npm run dev                  # local Worker at http://localhost:5173/mcp
npm run widgets:preview      # every widget state, TaskStatus included, without a server
npm run typecheck
npm test                     # tests in the Workers runtime, against step-14-dev
npm run db:migrate:all:production   # before a deploy: both production databases
npm run deploy               # learn-mcp-step-14 on the second Cloudflare account
```

### The task lifecycle in my words (prompt 2)

- **Opt-in per request:** the server declares `io.modelcontextprotocol/tasks` in `server/discover`; a client declares it in each request's client capabilities. Only then may a tool answer with a task (`resultType: "task"`).
- **Statuses:** `working`, `input_required` (the server needs an answer; back to `working` after `tasks/update`), then one of `completed`, `failed`, `cancelled`, which never change again.
- **Three methods:** `tasks/get` (status, plus `inputRequests`, `result` or `error`), `tasks/update` (answers), `tasks/cancel` (cooperative). There is no `tasks/list` and no `tasks/result`: the result comes inside `tasks/get`.
- **Progress** is only the `statusMessage`. A tool error is still `completed` (with `isError`); `failed` is for execution errors. An unknown task ID is `-32602`.

## My decisions

- **The task is complete when the report is saved,** with the saved report as its result. Approval and publishing carry on in the same run, outside the task (`approve_report`, `get_report_status`): otherwise a task would stay `working` for up to 7 days waiting for someone else.
- **A period of months, not a year,** so "more than a year of orders" can happen: more than 12 months moves the task to `input_required` with a form stating the months and the order count.
- **Only the starter sees a task.** Another company's task ID, a colleague's, and a made-up one all get `-32602 "Task not found"`. Admins still see every report with `get_report_status`.
- **Cancel:** `tasks/cancel` ends the row as `cancelled` first (guarded, so the run's own writes then change nothing), then terminates the Workflow run.
- **No cancel tool for clients without Tasks (a known limit).** Claude offered to add a `cancel_sales_report` tool; I chose not to. Cancelling is `tasks/cancel`, which only a client with Tasks can send, and the README keeps `start_sales_report` and `get_report_status` as the fallback, with no cancel. Today neither Claude nor ChatGPT declares Tasks, so a report can't be cancelled from either client. A report waiting for its size to be confirmed cancels itself after 24 hours, and a built one expires if nobody approves it within 7 days.
- **The widget follows the report with `get_report_status`,** because an MCP Apps page can call the server's tools but not `tasks/get`. That works in hosts with and without Tasks.
- **What the tests made us fix:** the SDK lifts `inputResponses` out of `tasks/update`'s params into `ctx.mcpReq.inputResponses`. The first version read it from params and never saw an answer; the tests caught it. Also, the SDK has no server side for the Tasks extension (it allows `tasks/get` and `tasks/cancel` to be registered again for it, and checks `Mcp-Name` against the task ID), and its `Client` rejects a `tools/call` answered with a task, so the task tests send raw JSON-RPC (`test/helpers/tasks.ts`).

## Tenant isolation

A task ID from another company is refused by `tasks/get` and by cancel. Every task method reads the report with `TASK_REPORT_SQL, [ctx.orgId, taskId, ctx.userId]` (`src/tasks/extension.ts`): the company comes only from the verified token, row-level security keeps the query to it, and only the user who started the report sees it as a task. So another company's task, a colleague's and an ID nobody used get the same `-32602 "Task not found"`, and nothing changes. Tested in `test/report-tasks.test.ts` ("refuses another company's and a colleague's task ID, and a made-up one, with -32602": also checks the owner's run is not terminated) and in `tests/tenancy/cross-tenant.test.ts` ("through the Tasks methods, with the ID of one of its tasks").

## Authority at run time

The answer to the size question goes to the Workflow run, and the run checks, when it arrives, that it came from the starter and that the starter is still a member (`step.do("check confirmation", …)` in `src/reports/workflow.ts`). A starter removed while the question waits can't answer through the server at all (the tenant module re-checks membership on every request), and an answer already on its way cancels the report with "Cancelled: the user who started it is no longer a member of the company." Nothing is read or saved for them. Tested in `test/report-tasks.test.ts` ("cancels the task, with the reason, when its user is removed from the company while it waits").

## Claude and ChatGPT support

The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) (checked 2026-12-22) lists no Tasks support for Claude (web, Desktop, Code) or ChatGPT; the step README says Claude made Tasks generally available on 2026-11-24 for Pro, Max and Ultra plans, still rolling out elsewhere. In my tests **neither client declared the Tasks extension**, so neither got a task: in Claude, the 18-month report came back with the no-Tasks answer ("Nothing has started: confirm in the chat to build it"), which the server only gives when the request doesn't declare `io.modelcontextprotocol/tasks`. Both clients used the fallback (a report ID, followed with `get_report_status`), and the rest of the server worked in both. The task path itself is proven by the tests below, with a client that declares the extension.

- **Claude, as Sara** (admin, shared database; `claude.png` to `claude-3.png`): the January to December 2026 report (`1dde4a13`) was built, and the TaskStatus widget showed 138 orders, 2,112 units, Rs 2,099,855, October the best month, Canola Oil 5L and Lahore Tikka House on top: the same as my SQL oracle and as `get_sales_summary` for 2026. The 18-month report stated its size (18 months, 150 orders) and started nothing; I said no. "Cancel that sales report task" had nothing to cancel, because without Tasks the report never started. Approved and published at 14:11.
- **ChatGPT, as Omar** (admin, enterprise company with its own database; `chatgpt.png` to `chatgpt-5.png`): the 2026 report (`12dbc387`) with the same figures, read from his own database. The 18-month report stated its size first; I confirmed with ChatGPT's own button, and it called again with `confirm_large_report: true`: report `4be82afc`, 150 orders, 2,281 units, Rs 2,202,180, as the oracle says. `start_sales_report` for 2025 built report `d8ce53ac` (12 orders, Rs 102,325). `approve_report` sent the approval; ChatGPT's one-minute wait ended before the cooling-off pause did, and the report was published at 14:15 (checked in his database).

## Setup and resources

- **Copied from step 13:** source and config only (no README, NOTES, screenshots, step-check reports, `node_modules`, `.cloudflare`, `.dev.vars` or `.dev.vars.production`; `.dev.vars.ai` on purpose, because its Workers AI token belongs to the account). The step number changed to 14 everywhere except `db/migrations/`, whose applied files are checksummed.
- **My own resources (second Cloudflare account):** D1 `learn-mcp-step-14-auth`, KV `learn-mcp-step-14-settings`, queues `learn-mcp-step-14-order-imports` and `-dlq`, Workflow `learn-mcp-step-14-sales-report`, and Hyperdrive `learn-mcp-step-14` (`d4d36521…`) and `learn-mcp-step-14-retailer` (`08d66cb8…`), both as `stockroom_app` with caching off. Nothing is shared with step 13, which stays live for grading.
- **Neon:** the shared database's `step-14` and `step-14-dev` branches are in a **new Neon project** (the old one had no branches left), so they started empty: the migrations built the schema from 0001, and `npm run embed:test-fixtures` loaded the search fixtures the tests use. The retailer's `step-14` branches came from step 13's. I pasted the four owner strings into `.dev.vars` and `.dev.vars.production`; Claude checked, without printing them, that all four endpoints are different and none is step 13's.
- **Hyperdrive:** I ran `db:connector-password:production` and `npx cf hyperdrive create` in my own terminal, because the request holds the password. The retailer's first try timed out (its Neon compute was asleep); it worked once the compute was awake.
- **Deploy (2026-12-22):** migration 0015 on both production branches, then version `3682272b`. A newly generated `BETTER_AUTH_SECRET` went up with `--secrets-file` from a file outside the repo, deleted straight after.
- **Seeding (2026-12-22):** the sign-in database is new, so Sara and Omar signed up again. `db:seed:production` copied the Indus Traders demo data into Sara's company (323 spreadsheet rows, 7 categories, 19 products, 13 customers, 150 orders, 332 lines), and `embed:production` loaded her policies (15 passages) and 19 product descriptions. A `tenants` row (`enterprise`, `HYPERDRIVE_RETAILER`) makes Omar's company the enterprise company. His retailer branch still held step 13's Omar company (`oi3A1JEa…`); in one transaction on step 14's branch only, Claude copied its sales into his new company with `db:seed`'s statements, deleted the old rows, and checked that his is the only company left with matching counts before committing. Then `embed:production` loaded his search data.

## Tests

| What | How | Result | Date |
| --- | --- | --- | --- |
| Baseline: step 13's suite on the new branches | `npm test`, before any code change | 36 files passed (after loading the search fixtures on the new shared project) | 2026-12-22 |
| Typecheck | `npm run typecheck` (TypeScript 7.0.2) | clean | 2026-12-22 |
| Full suite, before the deploy | `npm test` against step-14-dev | 38 files, 611 tests, all passed | 2026-12-22 |
| Full suite, second run | work-checker `stepcheck --run` | 38 files, 611 tests, all passed | 2026-12-22 |
| Fresh copy of the commit | `git archive HEAD`, `npm ci`, `npm run typecheck` | clean; no secret files in the copy | 2026-12-22 |
| Tasks extension declared | `report-tasks`: "declares the Tasks extension in server/discover" | passed | 2026-12-22 |
| Task handle at once, followed to the saved report | `report-tasks`: "answers a Tasks client with a task handle at once …" | passed: the saved report, with the test company's 5 orders and 12 months | 2026-12-22 |
| No task for a client without Tasks | `report-tasks`: "answers a client without Tasks as start_sales_report does …" and "asks a client without Tasks to confirm …" | passed | 2026-12-22 |
| **Another company's task ID refused** | `report-tasks`: "refuses another company's and a colleague's task ID …"; cross-tenant: "through the Tasks methods …" | passed: `-32602` from get, update and cancel; owner's run not terminated | 2026-12-22 |
| `input_required` with the size form, accept and decline | `report-tasks`: 18-month report accepted, then declined | passed: built with 18 months / cancelled with the reason | 2026-12-22 |
| **Cancel terminates the Workflow run** | `report-tasks`: cancel while building, and while waiting | passed: run `terminated`, row `cancelled`, nothing saved | 2026-12-22 |
| **Authority at run time** | `report-tasks`: user removed while the task waits | passed: cancelled with "the user who started it is no longer a member of the company" | 2026-12-22 |
| Status mapping | `report-task-mapping` (9 tests) | passed | 2026-12-22 |
| Live `/mcp` | curl without a token, with a made-up token | 401 with `resource_metadata` / 401 `invalid_token` (Python's default user agent gets Cloudflare 403 error 1010, before the Worker) | 2026-12-22 |
| Claude (Sara) and ChatGPT (Omar) | the prompts above, figures against my SQL oracle | fallback path worked in both; figures match | 2026-12-22 |
| A real task in Claude or ChatGPT | in each client | **NOT RUN**: neither client declares the Tasks extension yet, so no client can start, watch or cancel a task; the task path is covered by the tests above | 2026-12-22 |

Known leftover: test runs leave report rows on the dev branches, as in step 13.

## Practice

Not done yet.

## Reflection

- What I learned: the Tasks feature of MCP. It sits on top of the Workflow from step 13, and it updates the status of the jobs given to it, so the AI app can follow a job without my own status tools.
- What was hard, and how I got past it: nothing was hard.
- What I will learn next on my own: Events.
