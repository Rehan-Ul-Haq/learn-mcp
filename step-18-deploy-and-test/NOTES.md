Live server: not deployed yet (will be https://learn-mcp-step-18.stockroom-16.workers.dev/mcp)
Route: FDE Hackathon
Hours: total ___
Defence video: ___

# Step 18 notes: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT

## What I built and how to run it

(to write)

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
- **Every push to `main` costs one eval run**, about $0.50, even if only my notes changed.

## Setup and resources

- **Cloudflare:** the same third account as steps 16 and 17.
- **My own resources:** D1 `learn-mcp-step-18-auth` (migrations applied locally and remotely), KV `learn-mcp-step-18-settings`, and four queues: order imports and events, each with a dead-letter queue. The Workflow and the Durable Object are created on deploy.
- **Staging's own resources:** D1 `learn-mcp-step-18-staging-auth` (migrations applied), KV `learn-mcp-step-18-staging-settings`, and its own four queues. Its Neon branches, `step-18-staging` in both projects, are copies of production's from before anyone used it.
- **First staging deploy (2026-12-24):** from my own terminal, with two new secrets from a private file outside the repo, deleted afterwards.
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
| CI on GitHub | second run, with the fix | **NOT RUN** yet | |

## Practice

Practice: not done yet

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
