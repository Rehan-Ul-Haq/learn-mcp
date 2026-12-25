Live server: https://learn-mcp-step-18.stockroom-16.workers.dev/mcp
Route: FDE Hackathon
Hours: total 4
Defence video: not done yet

# Step 18 notes: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT

## What I built and how to run it

I built the staging part, where we test everything to see if it is working. If everything is working, we approve it by hand and it moves to production. Staging lets me see how the app really behaves, so I know the Worker in production will behave the same way.

To run it:

```bash
cd step-18-deploy-and-test
npm install
npm run dev                          # local server, on my computer only
npm test                             # the whole suite, on my dev databases
npm run build:environments           # builds staging and production, and checks they share nothing
npm run check:secrets                # no secret in any file git would commit
npm run smoke -- --env production    # is it up, and does it ask for its own sign-in?
npm run oracle                       # 10 business questions on staging, against figures worked out without the server
```

A push to `main` deploys to staging. Production waits for my approval in GitHub Actions. The steps for a release and a rollback are in [RELEASE.md](RELEASE.md).

## My decisions

- **The shared database gets a new Neon project.** The one I made for step 14 had 9 of the free plan's 10 branches, and this step needs at least two more. A new project starts empty, so step 17's schema and data are copied in.
- **Step 17's evidence stayed in step 17.** I copied the code, `SECURITY.md`, `ARCHITECTURE.md`, `OBSERVABILITY.md`, the eval cases and the oracle, but not the screenshots, the results or `VERIFICATION.md`. Those describe step 17's server, so this step has to earn its own.
- **Step 17's IDs came out straight after the copy**, so this step could never touch step 17's data.

### The production plan

I approved the plan in [plan.md](plan.md) on 2026-12-24, before any code changed.

- **No custom domain for now.** The step asks for one, but I don't have a domain on any of my Cloudflare accounts. Production stays on its `workers.dev` address, and the domain will be one setting to fill in later. When I add it, everyone has to reconnect, because the address is part of every access token.
- **Dev runs only on my computer.** Staging and production are two separate Workers, each with its own sign-in database, settings store, queues, Neon branches and secrets.
- **Staging gets a copy of production's data once, before anyone uses it, and never again.** Today that is only demo and test companies, so no customer data reaches staging.

### How the three environments are set up

- **One switch in `cloudflare.config.ts` holds everything that differs.** A mode nobody planned stops with an error, so a typing mistake can't deploy the wrong thing.
- **The Worker works out its queue names from its own name.** They were typed in with production's names, so staging would have ignored its own messages.
- **One change from my plan:** the config and the code were going to share one file for those names. The local server wouldn't start, because it refuses to serve the Worker any file the config imports. The builds and all the tests had passed. Now each works out the names itself, and a check fails if they differ.
- **`npm run deploy` means staging.** Production has to be named. Neither command may create a missing resource by itself.
- **Each environment is built once.** `npm run build:environments` builds staging and production, fails if they share any name, ID or address, and keeps both builds. CI deploys those same builds with `--prebuilt`.
- **A check looks for secrets in every file git would commit**, by shape and, on my computer, by comparing with the real values in my `.dev.vars` files.

### How a release happens

`.github/workflows/step-18-ci.yml`, built from step 17's:

1. **Every push, on any branch:** the checks, the unit tests, the isolation suite and the other integration tests, and one build of each environment.
2. **Every push to `main`:** if all of that passed, the staging build is deployed, checked, and asked the 30 eval prompts.
3. **Production waits for my approval**, and only gets there if the evals passed. It deploys the build made in step 1, not a new one.

- **What blocks a release:** fewer than 27 of 30 right, either prompt about another company wrong, or any wrong live answer. It's step 17's pass mark. A smaller drop doesn't block, but every result is on the run's page, where I read it before I approve.
- **Production can't be reached without the approval rule.** GitHub creates a missing environment by itself, with no approval on it. So one job checks that the rule is there and stops if it isn't.
- **The evals have their own user on staging.** The saved sign-in on my computer changes each time it's used, and CI can't save the new one. So CI signs in with a password each time, as a plain member who can only read.
- **Migrations stay by hand.** CI has no owner's string for staging or production.
- **The first production release is by hand**, because the Worker's secrets have to go up with it. CI refuses to deploy production until they are there.
- **I kept one Neon owner password for all three branches of each project.** Neon copies it to a new branch, and I chose not to reset it, because the databases hold only demo data. The servers never use it. It's in `SECURITY.md` as an accepted risk, to change before real customers.
- **One Cloudflare token does both deploys in CI.** Cloudflare can't limit it to one Worker, so the staging job's token could also deploy production. I accepted that while the data is demo data. Before real customers, production gets its own Cloudflare account.
- **Every push to `main` costs one eval run**, about $0.50, even if only my notes changed.

### How I test the apps

[TEST-PLAN.md](TEST-PLAN.md) has 16 tests for staging and 7 for production.

- **I cut the plan from 28 tests to 16.** The automated tests and the evals already check all 29 tools on each release, so I only run what they can't see: the widgets, the confirmation and another company's data. The plan has a table showing where each tool is checked.
- **I test in claude.ai and ChatGPT, not in Claude Desktop.** It uses the same account and connector as claude.ai.
- **I test on staging first**, so a problem is found before production exists. ChatGPT gets its full run on production.
- **The test order is dated 30 September 2026.** The evals and the oracle check real 2026 figures, so an order dated today would make CI block the next release.
- **Omar had no policies or product search on staging**, because step 17 never loaded them for him, so I loaded both.
- **Fixed: "you haven't started any" is no longer an error.** It was one of the known issues I left in step 17. The import and report status tools now give it as a normal answer. A wrong ID is still an error.

## Setup and resources

- **Cloudflare:** the same third account as steps 16 and 17.
- **My own resources:** D1 `learn-mcp-step-18-auth` (migrations applied locally and remotely), KV `learn-mcp-step-18-settings`, and four queues: order imports and events, each with a dead-letter queue. The Workflow and the Durable Object are created on deploy.
- **Staging's own resources:** D1 `learn-mcp-step-18-staging-auth` (migrations applied), KV `learn-mcp-step-18-staging-settings`, and its own four queues. Its Neon branches, `step-18-staging` in both projects, are copies of production's from before anyone used it.
- **First staging deploy (2026-12-24):** from my own terminal, with two new secrets from a private file outside the repo, deleted afterwards.
- **First production deploy (2026-12-25):** from my own terminal too, with CI's build and two new secrets. Omar's company was pointed to its own database before he used it.
- **Secrets:** a fresh `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` in `.dev.vars`, not step 17's.
- **Neon:** the shared `step-18` and `step-18-dev` branches are in a new project. The migrations built the schema, and step 17's rows were copied in. The retailer's two branches came from step 17's, data included. All 19 tables match step 17's on all four databases. The connector role has a new password on both dev branches.
- **Hyperdrive:** four configs, shared and retailer for both staging and production, connecting as `stockroom_app` with query caching off. I ran the commands in my own terminal, because each request holds a password. Staging's shared one was first made from Neon's pooled address, so I changed it to the direct one.

## Tests

| What | How | Result | Date |
| --- | --- | --- | --- |
| Typecheck after the copy | `npm run typecheck` | clean | 2026-12-24 |
| Architecture check | `npm run check:architecture` | every rule holds | 2026-12-24 |
| Unit tests | `npm run test:unit` | 16 files, 310 passed, the same as step 17 | 2026-12-24 |
| Retrieval questions | `npm run eval:retrieval` | 10 of 10 found, 2 of 2 abstained | 2026-12-24 |
| Neon copy | row counts and a checksum of every table, against step 17 | all 19 tables and all 17 migrations match, on all four databases | 2026-12-24 |
| Integration tests on the new branches, before any code change | the integration suite, in two halves at the same time | 41 files, 606 passed, the same as step 17 | 2026-12-24 |
| Secrets check | four planted leaks: a Neon address, a local secret with no special shape, production's password alone, an API key | all four caught, and nothing found in the real files | 2026-12-24 |
| Environments check | staging given production's D1 ID, then a wrong queue name | both caught | 2026-12-24 |
| CI rehearsal | the build job in a clean copy, with no secrets and no sign-in | passed, except for the Hyperdrive IDs that don't exist yet | 2026-12-24 |
| Local server | `npm run dev`, then `curl` without a token | first try: it didn't start (see above). After the fix: 401, naming its own local address | 2026-12-24 |
| All tests with the three environments | unit, and integration on dev | 57 files, 925 passed (319 unit, 606 integration) | 2026-12-24 |
| Staging live, not signed in | `curl` without a token | 401, naming staging's own address | 2026-12-24 |
| Staging's data | the oracle's rows moved to staging's Sara (864) and Omar (844), 1,751 old rows deleted, one checked transaction for each database | every other company's rows unchanged | 2026-12-24 |
| Oracle on staging, the tools over MCP | `npm run oracle`, as both test users ([results](verification/oracle-results-staging.md)) | 10 of 10 match, and the case that is wrong on purpose was caught | 2026-12-24 |
| CI on GitHub | first run, commit `d4c4193` ([run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/51614170606)) | tests and builds passed and staging was deployed. The evals stopped at their sign-in: the script expected a redirect, but the server answers a script with JSON. Production was skipped, as it should be. Fixed | 2026-12-24 |
| CI on GitHub | second run, commit `41b864a` ([run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/51617961719), [ci.png](ci.png)) | every job passed, and production waits for my approval | 2026-12-24 |
| CI on GitHub | third run, commit `c7bd3d7` ([run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/51633936195)) | first try: one test failed because a connection to Neon timed out, and nothing was deployed. Second try: every job passed | 2026-12-24 |
| Evals against staging, in CI | third run, `claude-opus-5-6` | tool choice 30 of 30, live answers 9 of 9, about $0.47 | 2026-12-24 |
| Evals against staging, in CI | second run, `claude-opus-5-6` | tool choice 30 of 30, live answers 9 of 9, about $0.45 | 2026-12-24 |
| Test plan on staging, in claude.ai as Sara | by hand, Sonnet 5.6 ([TEST-PLAN.md](TEST-PLAN.md)) | 15 of 16 passed, and all four widgets appeared. Tests 4 and 5 showed the "nothing started" error. It is fixed: 4 passed in the app, and 5 is seen on production, because Sara has a report on staging now | 2026-12-25 |
| Tenant isolation against staging's own databases | the cross-tenant suite, with a temporary login that was removed afterwards | 22 of 22 passed, and every other row was unchanged | 2026-12-25 |
| Oracle on staging, for the release | `npm run oracle` on commit `c7bd3d7` ([results](verification/oracle-results-staging.md)) | 10 of 10 match, and the case that is wrong on purpose was caught | 2026-12-25 |
| Browser check on staging, for the release | Claude in Chrome: Sara in claude.ai, Omar in ChatGPT ([results](verification/browser/results.md)) | 10 of 10 match, with every expected widget | 2026-12-25 |
| Release review | commit `c7bd3d7` against [REVIEW.md](REVIEW.md) ([findings](RELEASE.md), [evidence](VERIFICATION.md)) | 9 findings: 1 blocking (the ChatGPT check hadn't run, now it has), 2 important, 6 minor | 2026-12-25 |
| Production live (`c7bd3d7`, version `0ed2b4fc`) | smoke check, no token, a made-up token, and a real token from staging | up, and each one got a 401 | 2026-12-25 |
| Production's data | the sales data moved to the new Sara (864 rows) and Omar (844), 1,751 rows of old test companies deleted, one checked transaction for each database | the two demo companies unchanged | 2026-12-25 |
| First read call on production | claude.ai as Sara: who am I, and all orders | her own company and orders, SO-261224-P9DF9 first | 2026-12-25 |
| Practice rollback | on staging, back one version and forward again ([record](RELEASE.md)) | 10 seconds back, 9 forward, nobody signed out, no data changed | 2026-12-25 |
| All tests again | `npm test` on dev, through the work checker, then in three parts | first run: 925 passed. Second run: failed, and the checker doesn't keep the log, so I don't know which test it was. The same code then passed twice more: in three parts, and in the checker's last run, 925 each time | 2026-12-25 |
| Test plan on production, in claude.ai as Sara and ChatGPT as Omar | by hand ([results](TEST-PLAN.md#on-production-in-claude-and-chatgpt), [Claude 1](claude.png), [2](claude-2.png), [3](claude-3.png), [ChatGPT 1](chatgpt.png), [2](chatgpt-2.png)) | 7 of 7 passed in both apps | 2026-12-25 |
| Test plan in Claude Desktop | by hand | **NOT RUN**: it uses the same account and connector as claude.ai | |
| Production's logs, the first five hours | the commands in `OBSERVABILITY.md` | 27 tool calls, all ok, and no errors. About 1.3 seconds a call | 2026-12-25 |
| Tests after the status fix | the test files that use those two tools, and the unit tests | first run: 5 failed. Four were dropped connections and passed again. One still expected the old error, so I updated it. All pass now | 2026-12-24 |

## Practice

Practice: questions not done yet

## Reflection

- What I learned: how to build a staging part, where we test everything first. It shows the real behaviour of the app, so we can check that the Worker will behave the same way in production. Only when everything works do we approve it by hand and move it to production.
- What was hard, and how I got past it: nothing was very hard, everything was straightforward. The CI workflow was the one part that was a little bit hard, but we got past it easily.
- What I will learn next on my own: the CI workflow, and the production and staging setup.
