Live server: https://learn-mcp-step-13.rehan-panaversity.workers.dev/mcp (not deployed yet)
Route: FDE Hackathon
Hours: total (fill in)
Defence video: not done (step 13 isn't a milestone)

# Step 13 notes: Durable jobs with Cloudflare Workflows

## In my words

A year-end sales report is a job that doesn't fit in one tool call: it reads a whole year of orders, it has to survive a crash or a redeploy, and it has to wait for a manager to approve it, maybe for days. So I run it as a Cloudflare Workflow inside the same Worker that serves `/mcp`. The job is split into named steps, and Cloudflare saves what each finished step returned. If anything stops the job, it starts again from the top, but the finished steps hand back their saved results instead of running again, so it carries on from where it stopped. A tool starts the job and answers at once with a run ID, another tool checks on it, and a third sends the approval it waits for.

## Step 13 setup (prompt 1)

- **Copied from step 12:** source and config only (no README, NOTES, screenshots, step-check reports, `node_modules`, `.cloudflare` or any `.dev.vars` file), with the step number changed to 13 everywhere: Worker, server and package names, `LIVE_ORIGIN` (so `BETTER_AUTH_URL` and `MCP_RESOURCE_URL`), the Durable Object binding's Worker, the queue names, the Hyperdrive names in `connector-password.ts`, and the Neon branch names in comments and error messages.
- **One thing I left on purpose:** the comment in `db/migrations/0012_order_imports.sql` still says `learn-mcp-step-12-order-imports`. The migration runner keeps a checksum of every migration it has applied, and my step 13 branches inherited 0012 as already applied. Changing even a comment would make the runner report the file as edited after it ran.
- **My own resources (second Cloudflare account):** D1 `learn-mcp-step-13-auth` (auth migrations applied, local then remote: 19 tables), KV `learn-mcp-step-13-settings`, and the queues `learn-mcp-step-13-order-imports` and `learn-mcp-step-13-order-imports-dlq`. Nothing is shared with step 12, which stays live for grading.
- **Neon:** I created `step-13` and `step-13-dev` from step 12's branches in both projects (shared and retailer), so migrations 0001 to 0013 were already there. I put the owner connection strings in `.dev.vars` and `.dev.vars.production` myself; Claude checked, without printing them, that they are new and that dev and production are different branches. `npm run db:connector-password` gave the connector role a new password on both dev branches.
- **Secrets:** a new `BETTER_AUTH_SECRET` in `.dev.vars`, generated locally and never printed. Both `.dev.vars` files are readable only by me (`chmod 600`).
- **Hyperdrive:** `learn-mcp-step-13` (`090f350e…`, my production `step-13` branch) and `learn-mcp-step-13-retailer` (`4a439cab…`, the retailer's production `step-13` branch), both connecting as `stockroom_app` with query caching off. `npm run db:connector-password:production` gave the connector a new password on each production branch and wrote the request into `hyperdrive.json`; I ran `npx cf hyperdrive create` in my own terminal, because the request holds that password, and the file was deleted afterwards.

## Workflows in my own words (prompt 2)

- **Durable execution:** the job is a list of named steps, and each finished step's result is saved. After a crash, redeploy or long pause the job runs again from the top, but finished steps return their saved result instead of running again. Anything outside a step isn't saved and may happen twice, so everything that matters goes inside a step.
- **Steps (`step.do`):** the unit of saved work. The step's name is the key its result is saved under, so names must be the same every time the job runs. A step returns plain data (under 1 MiB), and it opens its own database connection.
- **Retries:** a step that throws runs again (by default 5 retries, waiting longer each time). A step can't know whether its last try failed before or after it wrote, so every step must be idempotent: running it twice gives the same result. `NonRetryableError` stops the retries when trying again can't help.
- **`step.sleep`:** the job pauses for a time, using no CPU, and wakes up by itself.
- **`step.waitForEvent`:** the job pauses until someone sends it an event (here `approve_report`) or the timeout passes. An event that comes early waits for it. A timeout throws, so I catch it and record that the report expired.

## What I built (prompts 3 to 5)

| Part | What it does |
| --- | --- |
| `db/migrations/0014_sales_reports.sql` | `sales_reports`: one row per report (who started it, the year, its status, the totals, who approved it), row-level security forced, and a unique index so a user builds one report at a time |
| `src/reports/workflow.ts` | `SalesReportWorkflow`, the Workflow class, with its seven named steps |
| `src/reports/store.ts` | The fixed SQL: the report row, and the page queries that add up a page of orders by month, product and customer |
| `src/reports/totals.ts` | Merges the pages into the report (pure: no clock, no database), in paisa |
| `src/reports/params.ts` | Zod schemas for the run's params (the tenant envelope, report ID, year) and the approval event |
| `src/tools/start-sales-report.ts`, `get-report-status.ts`, `approve-report.ts` | The three tools |
| `cloudflare.config.ts` | `exports.workflow` declares the class; `bindings.workflow` gives the tools `env.SALES_REPORT` |

### How to run it

```bash
cd step-13-cloudflare-workflows
npm install
npm run dev                 # local server on http://localhost:5173 (needs .dev.vars)
npm test                    # tests in the Workers runtime, against my step-13-dev branches
npm run typecheck
npm run db:migrate:all      # Neon migrations on every company database (:production for the live ones)
npm run deploy              # learn-mcp-step-13 on Cloudflare (second account)
```

## Why each step is safe to retry (prompt 3)

A step can fail after it did its work but before Cloudflare saved its result, and then it runs again. So every step must give the same result the second time:

- **check starter** only reads from D1. Its one write, ending the report as refused, only changes a report that is still `running`, so a second run finds nothing to change.
- **read orders page N** reads one page, fixed by its cursor (the last order of the page before). The same cursor always gives the same page, and the transaction is read-only. Its progress note writes the same text again.
- **add up totals** is pure: it only merges the pages it is given, so the same pages always give the same report.
- **save report** is an UPDATE that only moves the report from `running` to `awaiting_approval`. The second run finds it already moved and changes nothing, so there is one row with one set of totals.
- **wait for approval** and **cooling-off pause** are durable: once they have finished, a run that resumes doesn't wait or sleep again. If the wait times out, **mark expired** only ends a report that is still waiting.
- **publish report** publishes only a report that is `awaiting_approval`, and refuses only from that state too, so a second run can't publish twice or overwrite the result.

My test proves the last two: after a report is published it runs the save and the publish SQL again by hand, and both change 0 rows.

## What happens while the report waits for approval (prompt 5)

Once the report is saved, the run reaches `step.waitForEvent("wait for approval", { type: "report-approval", timeout: "7 days" })` and stops there. Nothing of it stays in memory: the Worker can go away, be redeployed or crash, and the instance just shows as `waiting`. It uses no CPU and, on the free plan, doesn't count toward the 100 instances that may run at once. Everything it needs later is already saved: the results of its finished steps, and the report itself in Neon.

When an admin calls `approve_report`, the tool checks they are an admin (the role read from D1 on this request), that the report is in their company and waiting, then sends the `report-approval` event with their own user ID from their token. Cloudflare wakes the run, which starts `run()` again from the top. Every finished step returns its saved result without running again, so it goes straight to the wait, which now returns the event. Then it sleeps a minute (also with no CPU), and the publish step reads D1 again: is the approver still an admin of the company, and is the starter still a member? Only then does it publish. If either has lost the right, the report ends as `refused`, with the reason saying who lost what, and is never published.

If nobody approves within 7 days, the wait throws, and the run marks the report `expired` with a reason that says to start a new one.

## My decisions

The first four were my choices when Claude asked during planning (2026-12-22). The rest came out of the plan, and each has a reason I can defend.

### What a report is

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| Period | A calendar year: `start_sales_report` takes an optional `year`, defaulting to this year in Pakistan time | Stockroom asked for **year-end** reports. A fixed year also means two reports of the same year can be compared, and I can check the totals against one SQL query. My demo data has a little 2025, so a 2025 report makes a quick small test | The last 12 months: no input, but the period moves every day, so two reports never match |
| Where the report lives | A `sales_reports` table in Neon, owned by the user who started it (`started_by`), with row-level security forced like every company table | Neon is my source of truth for business records. A finished Workflow run is kept by Cloudflare for only 3 days on the free plan, but a report must outlive that | Keeping the report only in the Workflow's output |
| Run ID | The report's ID (a UUID) is also the Workflow instance ID | One ID for both, so the model never mixes them up, and an instance ID can't be reused, which is what a report needs too | A separate run ID, and a table to map between them |

### Who may do what

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| Who starts a report | Any member of the company | Members can already read the sales totals; the report only reads | Admins only |
| One at a time | Each user builds one report at a time, enforced by a unique index on running reports, not only by the tool's check | Two quick calls can't both pass a check; the database index holds even when they race. A report still `running` after 15 minutes is checked with the Workflow engine, and closed as failed if its run has stopped, so it can't block the user for ever | Only checking in the tool; or asking the engine every time (a brand-new run isn't always visible to it yet) |
| Who sees a run | The member who started it, plus every admin of the company | Admins approve reports, so they need to find them. A member's report isn't other members' business, the same as `get_import_status` | Starter only (an admin couldn't look up what they approve); the whole company (members see colleagues' reports) |
| Who approves | Admins only, and an admin may approve their own report; the approver is recorded in `approved_by` | My test companies each have one admin, so stricter rules would make the demo in Claude and ChatGPT impossible. Recording the approver keeps it accountable | Another admin must approve (separation of duties): stronger, but it needs a second admin in every company |
| Another company's run | An unknown ID, a colleague's report (for a member) and another company's report all get the same "no report with that ID" answer, and the tool looks up the Neon row first and calls the Workflow engine only if the row is in my company | No tool can tell anyone that another company's report exists, and an instance ID alone never opens anything | Asking the engine first and checking the company afterwards |

### Authority at run time

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| When rights are checked | When the job starts, before the report is saved, and right before publishing | The job can run for days. Someone may be removed or demoted after they started or approved it (AGENTS.md, "Authority at run time") | Trusting the roles from the moment the tool was called |
| What the run carries | The tenant envelope (company, user, request ID), no role and no database | Roles and the company's database are read fresh from D1 each time | Putting the role in the params, where it could go out of date |
| If someone lost their right | The report ends as `refused` with a clear reason, and is never published | The user sees why it stopped, and it doesn't restart by itself if the role comes back | Publishing anyway, or leaving it waiting |

### How the Workflow runs

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| Reading the year | In pages of 200 orders (keyset on date and order number), one step per page | Each page is saved as it finishes, so a failure on page 7 doesn't read pages 1 to 6 again, and progress can be shown | One giant query in one step |
| Adding up | Each page is added up **in SQL** (by month, product and customer); JavaScript only merges the small partial totals | On the Workers free plan a Workflow step gets only 10 ms of CPU. Waiting on Neon doesn't count, but adding up thousands of rows in JavaScript would | Reading every order line into JavaScript |
| Size cap | At most 100 pages (20,000 orders) per report, with a clear refusal beyond that | Stays far inside the free plan's 1,024 steps per run | No cap |
| Saving | The tool creates the row first; the Workflow's save is an UPDATE guarded by `status = 'running'` | A retried save finds the report already moved on and changes nothing, so there is only ever one row with one set of totals | An INSERT from the Workflow, which a retry could repeat or fail on |
| Money | Each page adds up revenue in paisa (whole numbers) in SQL; rupees only at the end | Adding floats page by page drifts by fractions of a paisa; whole numbers add up exactly, so the report matches the oracle to the paisa | Adding rupee amounts as floats |
| Waiting for approval | `step.waitForEvent` with a 7-day timeout; after that the report is `expired` | A week covers a manager who is away for a few days, and a waiting run uses no CPU and doesn't count toward the free plan's running instances | Waiting forever, or only one day |
| Pause before publishing | `step.sleep` for 1 minute after approval, then the final checks and publish | It teaches `step.sleep` for real, and it gives a cooling-off window where a mistaken approval or a demotion still stops the report, which is exactly what the required test checks | No sleep; or publishing at 09:00 the next morning, which is realistic but would make the demo wait overnight |
| If a step keeps failing | One last step marks the report `failed` with a short reason, then the run ends as errored | The report never sits at "running" forever; `get_report_status` can say what went wrong | Leaving the status to the engine, which forgets finished runs after 3 days |
| Config | `exports.workflow` plus `bindings.workflow`, named `learn-mcp-step-13-sales-report` | The README asks for both. The binding is also what the test helpers need, and the step number in the name keeps step 14's Workflow separate | Calling it through `ctx.exports` with no binding |

## Tested in Claude and ChatGPT

(After I deploy.)

## Tenant isolation

(After the tests.)

## Tests

(After `npm test`.)

## Practice

(My answers to the practice questions.)

## Reflection

(In my own words: what I learned, what was hard and how I got past it, what I will learn next on my own.)
