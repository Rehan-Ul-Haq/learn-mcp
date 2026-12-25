# Production plan: dev, staging and production for `learn-mcp-step-18`

## Context

Stockroom is going live with paying customers. Today step 18 has one configuration and no staging, so an untested release would go straight to customers. This plan gives the server three separate environments, so every release is proven on staging before production changes.

**What approving does:** I save this text as `step-18-deploy-and-test/plan.md` and stop. Nothing else changes until you send prompt 3.

**Where things stand:** step 18 is not deployed. Production's D1, KV, queues and Neon branches exist. Its two Hyperdrive configs don't yet.

## The three environments

One `cloudflare.config.ts` with a switch on `mode`. A mode is a separate Worker because it returns a different name.

| | dev | staging | production |
| --- | --- | --- | --- |
| Mode | `development` (also tests) | `staging` | `production` |
| Runs | on your Mac, never deployed | Cloudflare, third account | Cloudflare, third account |
| Worker name | `learn-mcp-step-18-dev` | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| Address | `http://localhost:5173` | `learn-mcp-step-18-staging.stockroom-16.workers.dev` | `learn-mcp-step-18.stockroom-16.workers.dev` |
| D1 (sign-in) | local copy | `learn-mcp-step-18-staging-auth` **new** | `learn-mcp-step-18-auth` |
| KV (settings) | local copy | `learn-mcp-step-18-staging-settings` **new** | `learn-mcp-step-18-settings` |
| Neon, shared and retailer | `step-18-dev` | `step-18-staging` **new** | `step-18` |
| Hyperdrive, caching off | none, connects directly | `learn-mcp-step-18-staging` and `-staging-retailer` **new** | `learn-mcp-step-18` and `-retailer` **new** |
| Queues: order imports, events, each with a `-dlq` | local | `learn-mcp-step-18-staging-…` **new** | `learn-mcp-step-18-…` |
| Workflow | local | `learn-mcp-step-18-staging-sales-report` | `learn-mcp-step-18-sales-report` |
| Durable Object `UserState` | local | the staging Worker's own | the production Worker's own |
| Hourly events relay | local | on | on |

Durable Objects and Workflows belong to the Worker that declares them, so a separate Worker name is enough to separate them. They are created on the first deploy.

## Custom domain: ready, but not used yet

You chose no domain for now. **This departs from the step's instructions**, which ask for production on a custom domain. It isn't in the submission checklist.

- Each environment gets one `domain` setting, empty for now. When it's filled in, the config sets `domains: [domain]`, builds the server's address from it and turns the `workers.dev` address off, so there is one way in.
- **Adding it later:** the domain must be active on the third account first. The address is part of every access token, so everyone has to reconnect in Claude and ChatGPT.
- Preview URLs are off in both deployed environments, so no unreleased version gets a public address.

## Code changes (prompt 3)

1. **`cloudflare.config.ts`**: a switch on `mode` returns each environment's names, address, domain and resource IDs. An unknown mode stops with an error. Dev gets no real resource IDs, so it can't reach a deployed database by mistake.
2. **New `src/names.ts`**: one function that builds the queue and Workflow names from the Worker's name, used by both the config and the code. **Without this, staging would break:** `src/imports/consumer.ts`, `src/events/delivery.ts` and `src/reports/params.ts` have production's names typed in, so staging wouldn't recognise its own messages.
3. **New `WORKER_NAME` setting** (not a secret), read by `queue()` in `src/index.ts`, and by `src/server.ts` so an AI app shows which environment it's connected to.
4. **Scripts:** `auth-migrate.ts`, `connector-password.ts`, `evals-token.ts`, `evals.ts` and `verify-oracle.ts` take an environment. Evals and the oracle default to staging, and each environment has its own saved sign-ins and company IDs.
5. **`package.json`**:
   - `deploy:staging` and `deploy:production` run `cf deploy --mode … --no-provision`, so a missing resource stops the deploy instead of being created quietly.
   - `deploy` becomes staging. A bare `npx cf deploy` means production, so use the npm scripts.
   - `:staging` versions of the `db:*` and `embed` scripts.
6. **Tests:** update `test/config.test.ts`. Add `scripts/check-environments.ts`, which builds staging and production and fails if they share any name or ID, or use one from another step.
7. **Docs:** `.dev.vars.example`, `SECURITY.md` (the secrets table) and `OBSERVABILITY.md`.

## Secrets

| Secret | Where it lives |
| --- | --- |
| `BETTER_AUTH_SECRET`, `REQUEST_STATE_KEY` | Different random values per environment. Dev in `.dev.vars`, the others as Worker secrets |
| Neon owner strings | `.dev.vars`, `.dev.vars.staging`, `.dev.vars.production` on your Mac. No Worker ever has them |
| Neon connector passwords | One per branch, held only by Hyperdrive (dev's is in `.dev.vars`) |
| `ANTHROPIC_API_KEY` | `.dev.vars`, and a CI secret in prompt 4 |

The first deploy of each Worker uploads its two secrets with `--secrets-file`, from a private file outside the repo that you delete afterwards. Later deploys keep them.

## Data

- **Staging is copied from production once, now, before anyone uses it.** Both hold only demo and test companies. It's never refreshed from production after that, so no customer data reaches staging.
- **Each environment has its own users and companies.** Sara and Omar sign up separately on each, so there are different company IDs and no shared sign-in.
- **After you sign up:** Omar's routing row goes in first, then the oracle's rows move to the new companies in one checked transaction per database.
- **Leftovers:** the copied databases also hold companies from step 16. I'll list what's there and ask before deleting anything, and only in step 18's databases.
- **Schema changes** go to dev, then staging, then production, always before the code that needs them, and must work with the old code too. A rollback restores code, not data.

## Free plan limits on the third account

| | Limit | Now | After this plan |
| --- | --- | --- | --- |
| Hyperdrive configs | 10 | 4 | 8 |
| Scheduled triggers | 5 | 2 | 4 |
| D1 databases | 10 | 3 | 4 |

- **Step 19** fits only with a production environment and no staging. That takes Hyperdrive to 10 and triggers to 5.
- **Step 20** then needs a fourth account, or steps 16 and 17 graded and cleaned up.
- **Neon** allows 10 branches per project. Check that the retailer project has room for one more.

## Order of work

| # | Who | What |
| --- | --- | --- |
| 1 | Claude | Code changes above, then all tests on dev |
| 2 | You | In Neon, create `step-18-staging` from `step-18` in both projects. Paste both direct owner strings into `.dev.vars.staging` |
| 3 | Claude | Create staging's D1, KV and four queues, and apply the D1 migrations |
| 4 | You | Create the four Hyperdrive configs in your terminal, from commands I give you |
| 5 | Claude | Put the IDs in the config and run `check-environments` |
| 6 | You | Deploy staging with its secrets file, then sign up as Sara and Omar |
| 7 | Claude | Move staging's rows, then run the checks below |
| 8 | Both | The same for production, only after staging passes and you say yes |

Prompt 4 adds the CI pipeline with your manual approval before production, prompt 5 the test plan for each AI app, and prompt 6 the release checklist, `REVIEW.md` and a practice rollback.

## Verification

**Before any deploy**
- Typecheck, architecture check, and all unit and integration tests, including the cross-tenant suite, on dev.
- `cf deploy --dry-run` for both modes, and `check-environments`.
- No secret in the build output or in any file git would commit.

**On staging, then production**
- `/mcp` answers 401 without a token, and its sign-in details name its own address.
- A token from staging is refused by production, and the other way round.
- As a test user: list the tools and make one read call.
- On staging only: a small import (queue), a report through approval (Workflow) and a draft order (Durable Object). Each must appear in staging and nowhere in production.
- The oracle matches 10 of 10, and the evals pass on staging.
- The cross-tenant suite passes against staging's databases. It creates test companies and removes them.
- Steps 16 and 17 still answer.

## Not in this plan

- **Running the Worker near Singapore.** Step 17's trace showed most of a call's time is distance to the database. It's one `placement` setting, but it changes behaviour, so I left it for you to decide.
- **Workers Paid.** Everything here fits the free plans.

## Changes since this plan was approved

> **Approved by me on 2026-12-25.** The plan above is as I approved it on 2026-12-24.

| # | The plan said | What was done instead | Why |
| --- | --- | --- | --- |
| 1 | One function builds the queue and Workflow names, "used by both the config and the code" | The config writes the names itself, and `src/names.ts` does it for the code. A test and `npm run build:environments` fail if the two differ | `npm run dev` won't start if the config imports a file the Worker uses |
| 2 | Nothing about the tools | "You haven't started any" is a normal answer in `get_import_status` and `get_report_status`, with a new field, `started` | A known issue from step 17, seen again in the test plan |
| 3 | Check the queue on staging with a small import | Use what already happened on staging: a saved order sends its event through the events queue, a report runs the Workflow, and every call counts in the user's Durable Object | The same proof, without writing more test data |
| 4 | Every environment's secrets are different | True for everything the Worker uses. Neon's owner password is the same on all branches of a project | I chose to keep it while the data is only demo data ([SECURITY.md](SECURITY.md)) |
