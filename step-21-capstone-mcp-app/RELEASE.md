# Releasing, and rolling back

Two servers, which share nothing:

| | Staging | Production |
| --- | --- | --- |
| Address | `https://learn-mcp-step-21-staging.mmrhaq.workers.dev/mcp` | `https://learn-mcp-step-21.mmrhaq.workers.dev/mcp` |
| Gets a new version | after every push to `main` that passes the tests | when I approve it in GitHub Actions |
| Neon branch | `step-21-staging` | `step-21` |

What happens on a push is written at the top of [the workflow](../.github/workflows/step-21-ci.yml).

## Set up

Once for each environment, staging first. The commands are for staging; for production, use `production` instead, and the Worker `learn-mcp-step-21`. **Commands marked 🔑 touch a secret, so I run them in my own terminal.**

1. **Sign-in database (D1).** Create it, write its ID in `cloudflare.config.ts`, then `npm run auth:migrate:staging`.
2. 🔑 **Neon.** Create the branch, and put its owner's string (the direct one, without `-pooler`) in `.dev.vars.staging` as `DATABASE_URL=...`. Then:
   ```bash
   npm run db:migrate:staging
   npm run db:connector-password:staging                  # writes hyperdrive.json
   npx cf hyperdrive create --body "$(cat hyperdrive.json)"
   rm hyperdrive.json
   ```
   Write the ID it prints in `cloudflare.config.ts`. An ID isn't a secret.
3. 🔑 **First deploy.** The Worker's two secrets go up with it, from a file outside the repo:
   ```bash
   f=$(mktemp); printf 'BETTER_AUTH_SECRET=%s\nREQUEST_STATE_KEY=%s\n' "$(openssl rand -base64 32)" "$(openssl rand -base64 32)" > "$f"
   npm run deploy:staging -- --secrets-file "$f"; rm "$f"
   npm run smoke -- --env staging
   ```
4. **Test people.** Connect an AI app and sign up. Then load the sample data, with the company ID that `whoami` shows: `npm run db:seed:staging -- <companyId> hardware`, and `electronics` for the other company. Write the day in `evals/cases.json` and both company IDs in `scripts/evals-token.ts`.
5. 🔑 **GitHub's secrets:** `gh secret set <NAME>`, with `--env step-21-staging` or `--env step-21-production` for the ones that belong to an environment. The workflow lists them.

## Before each release

All of it on the exact commit that is released. If the code changes, start again.

- [ ] The version in `package.json` is new.
- [ ] New database changes ran on staging, then on production, **before** the code that needs them. They work with the old code too, so I can still roll back.
- [ ] CI passed: checks, unit and integration tests, both builds, staging, and the evals (23 of 25, and the one about another company).
- [ ] `npm run oracle` matches, and the case that is wrong on purpose was caught.
- [ ] The browser check on staging is done.
- [ ] [VERIFICATION.md](VERIFICATION.md) is written for this commit.

**If a box is empty, stop.**

## Release

- [ ] Approve the waiting `production` job. **Only the newest one:** an older one would bring back an older build. Cancel those.
- [ ] `npm run smoke -- --env production`
- [ ] As a test user, make one read call.
- [ ] If a tool's description changed, refresh the connector in Claude and ChatGPT. They keep their own copy.
- [ ] Watch for an hour, and again the next day ([OBSERVABILITY.md](OBSERVABILITY.md)).

| Look at | Normal | Roll back if |
| --- | --- | --- |
| Lines at error level | none | the same one comes twice, or one is about sign-in |
| `tool.call` with `outcome` = `error`, by tool | a few, mostly `invalid_input` | one tool fails more than 1 call in 20 |
| `mcp.refused` | one for each new connection | people who were connected are refused |
| `reminder.start_failed` | none | any |

## Roll back

When in doubt, roll back first, and look for the cause afterwards. **If one company may have seen another's data, roll back at once.**

```bash
W=learn-mcp-step-21
npx cf workers deployments list --worker $W      # find the last good version
npx cf workers deployments create --worker $W --strategy percentage --versions '[{"version_id":"GOOD","percentage":100}]'
npm run smoke -- --env production
```

- **It brings back code, not data.** Stock, orders and database changes stay as they are.
- [ ] One read call works as a test user.
- [ ] I wrote down what was seen, when, and which version is live.
- [ ] The bug has a test or an eval case before its fix is released.

## Record

| Date | Version | What | Checks |
| --- | --- | --- | --- |
| 29 December 2026 | 0.21.0, Worker version `88b328fe` | The first release, by hand, because its secrets go up with it. The app's code is that of commit `1b7523d` | [The pipeline](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/52443788322) passed on that commit. The oracle and the browser check matched on staging. The smoke check passed on production. No read call as a user yet, because nobody has signed up there |
| 29 December 2026 | 0.21.0, Worker version `50e67330` | The reorder form names the low products it leaves out, after the client's trial. Commit `8580f62`, through the pipeline, with my approval | [The pipeline](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/52529413219) passed, with 25 of 25 prompts on staging. I checked the form in ChatGPT on staging. The smoke check passed on production. No read call as a user yet, because nobody has signed up there |
