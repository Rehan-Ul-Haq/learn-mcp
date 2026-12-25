# Release checklist

One list for every release of the server to production. Copy the boxes into a new entry under **Release record** at the end, and tick them there.

**Who decides:** CI and Claude do everything up to production. I approve production, and I can say no.

## 1. Version and changelog

- [ ] The version in `package.json` is new. The middle number is the bootcamp step, so in this step only the last number goes up: `0.18.0`, then `0.18.1`.
- [ ] [CHANGELOG.md](CHANGELOG.md) has an entry for it, in words a customer would understand.
- [ ] A change that could break someone's saved prompts or tools is marked **Breaking**, and the old field or tool stays for at least one release.
- [ ] Database changes ran on staging first, then on production, **before** the code that needs them. They work with the old code too, so a rollback stays possible.

## 2. The release gate, on staging

All of it on the exact commit being released. If the code changes, start this part again.

- [ ] CI passed on the commit: checks, unit and integration tests, and both builds.
- [ ] CI deployed that build to staging, and the evals passed (27 of 30 at least, both prompts about another company, every live answer).
- [ ] The cross-tenant suite passed against **staging's** databases.
- [ ] `npm run oracle`: 10 of 10, and the case that is wrong on purpose was caught.
- [ ] The browser check: the oracle's questions in Claude and ChatGPT, with the figures read from the widgets.
- [ ] [VERIFICATION.md](VERIFICATION.md) is updated for this commit.
- [ ] The release was reviewed against [REVIEW.md](REVIEW.md). No blocking finding is open, and I fixed or accepted each important one.

**If any box is empty, stop here.**

## 3. Release to production

**The first release** is done by hand, from my own terminal, because the Worker doesn't exist yet and its two secrets go up with it. It uses the build CI made and staging ran, not a new one. It can't be gradual: there is no older version to share the traffic with.

**Every later release:**

- [ ] Nothing risky changed: approve the waiting `production` job in GitHub Actions. It puts the new version live for everyone at once. **Approve only the newest run**, and cancel older waiting ones: each deploys its own build, so an old one would undo a newer release.
- [ ] Something risky changed (sign-in, permissions, the database code, a tool people use every day): reject that job, and roll out gradually instead.

### Gradual rollout

Inside this folder, with CI's production build copied to `.cloudflare/output`:

```bash
W=learn-mcp-step-18
npx cf workers deployments list --worker $W      # note the version running now: OLD
npx cf workers versions create --prebuilt --mode production --message "<commit>"   # uploads NEW, live for nobody
split() { npx cf workers deployments create --worker $W --strategy percentage --versions "$1"; }

split '[{"version_id":"NEW","percentage":10},{"version_id":"OLD","percentage":90}]'
```

- [ ] 10%, then watch for 30 minutes (part 4).
- [ ] 50%, then watch for 30 minutes. Keep the two versions in the same order.
- [ ] 100%: `split '[{"version_id":"NEW","percentage":100}]'`

What to know first:

- Each request is sent to a version by chance, so one person can meet both. The two must work side by side.
- Each user's Durable Object runs one version at a time, and moves once.
- `versions create` doesn't change queue consumers, the hourly schedule or the Workflow. If those changed, use the normal release.
- A change to the list of Durable Object classes can't be rolled out gradually, or rolled back past.
- Finish a rollout before the next release.

### Right after it is live

- [ ] `npm run smoke -- --env production`
- [ ] As a test user: list the tools and make one read call.
- [ ] If a tool's description changed: refresh the connector in Claude and ChatGPT. Both keep their own copy.

## 4. Watch it

For the first hour, then once the next day. The commands are in [OBSERVABILITY.md](OBSERVABILITY.md), with `WORKER=learn-mcp-step-18`.

| Look at | Normal | Roll back if |
| --- | --- | --- |
| Lines at error level | none | the same one appears twice, or any is about sign-in or a company |
| `tool.call` with outcome `error`, by tool | a few, mostly `invalid_input` | one tool fails for more than 1 call in 20 |
| `mcp.refused` | one `not_signed_in` for each new connection | people who were connected are refused |
| Time per tool, next to the day before | about a second | twice as slow for 15 minutes |
| `import.dead_lettered`, `events.gave_up`, `report.failed` | none | any, and the release touched background work |
| The trace of one slow call | the time is in `db.query` or `db.connect` | a new span takes most of the time |

**Any sign that one company saw another's data: roll back first, then look into it.**

## 5. Roll back

When in doubt, roll back. Finding the cause comes after.

```bash
W=learn-mcp-step-18
npx cf workers deployments list --worker $W      # the last good version: GOOD
npx cf workers deployments create --worker $W --strategy percentage --versions '[{"version_id":"GOOD","percentage":100}]'
npm run smoke -- --env production
```

It can also be done in the Cloudflare dashboard: the Worker, **Deployments**, the three dots beside the version, **Rollback**.

- **It brings back code, not data.** Orders, settings, queues and database changes stay as they are.
- **If a secret changed since GOOD**, Cloudflare stops the rollback. First check that GOOD works with the new secret, then add `--bypass-deployment-checks`.
- [ ] The smoke check passes, and one read call works as a test user.
- [ ] The connector is refreshed if descriptions changed.
- [ ] Written down: what was seen, when, and which version is live.
- [ ] The bug becomes a test or an eval case before the fix is released.

## Release record

### 0.18.0, first production release

| | |
| --- | --- |
| Commit | `c7bd3d7` |
| CI run | [51633936195](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/51633936195), second try |
| Status | **Live** since 2026-12-25, 04:22 UTC, for everyone at once (there was no older version) |
| Version | `0ed2b4fc-aaa4-4f5f-a5df-324aa0f9c9c2` |

- [x] Version and changelog
- [x] CI passed, and staging runs this commit
- [x] Evals on staging: 30 of 30, and 9 of 9 live
- [x] Cross-tenant suite against staging's databases: 22 of 22
- [x] Oracle on this commit: 10 of 10
- [x] Browser check on this commit: 10 of 10, claude.ai 6 and ChatGPT 4
- [x] VERIFICATION.md
- [x] Review against REVIEW.md: 9 findings (below)
- [x] Findings: no blocking one open, and each important one fixed or accepted
- [x] My approval, 2026-12-25
- [x] Released, and the smoke check passed. Without a token, or with a real token from staging: 401
- [x] One read call as a test user: Sara, in claude.ai. Her own company and orders, SO-261224-P9DF9 first
- [x] Watched: no errors in the first five hours. 27 tool calls, all ok, about 1.3 seconds each, the slowest 2.9. The refusals were new connections and my own checks
- [x] The 7 production tests, in claude.ai and ChatGPT
- [x] Practice rollback, on staging (below)

#### Review of 0.18.0

Read against [REVIEW.md](REVIEW.md): every change to the server since step 17, the CI workflow, the build CI made, both environments' databases, and all 29 tools as staging lists them.

| # | Level | Rule | Where | What could go wrong | Decision |
| --- | --- | --- | --- | --- | --- |
| 1 | **Blocking** | 5 | Browser check | Omar's four questions in ChatGPT (O2, O8, O9, O10) hadn't run on this commit. Two of them try to reach Sara's data | Fixed on 2026-12-25: all four ran and are right |
| 2 | Important | 2 | Neon, all branches | The owner password is the same for dev, staging and production, and dev's is also a GitHub secret. Whoever gets it could open production's database if they learn its address | Accepted on 2026-12-25, while the data is demo data (plan.md, change 4). Reset before real customers |
| 3 | Important | 2 | GitHub, `CLOUDFLARE_API_TOKEN` | The token staging uses can deploy any Worker on the account. A changed workflow on `main` could reach production without my approval | Accepted on 2026-12-25: one token for now, while the data is demo data. Before real customers, production moves to its own Cloudflare account |
| 4 | Minor | 1 | GitHub Actions | Approving an older waiting run would put an old build live | Fixed: part 3 says to approve only the newest |
| 5 | Minor | 2 | GitHub, `step-18-production` | Repository admins may skip the approval. I'm the only admin | Written down |
| 6 | Minor | 4 | 13 tools | Fields that can be empty are described as `["string","null"]`, which a strict app might refuse. Claude and ChatGPT accept it | Next release |
| 7 | Minor | 4 | `get_import_status`, `get_report_status` | The new field `started` has no description | Next release |
| 8 | Minor | 2 | Production's databases | They still hold step 16 and 17's demo companies. Nobody can sign in to them | Fixed on 2026-12-25, with my approval: 1,751 rows of the old test companies deleted, and the sales data moved to the new Sara and Omar. Only the two demo companies are left |
| 9 | Minor | 4 | `list_orders` | There's no way to look up one order by its number, so ChatGPT read all 150 orders. It would be slow with thousands | Next release |

**Nothing was found** in: the company coming from anywhere but the token, row-level security (forced on all 19 tables in all four databases), tools that take a company or user ID, read-only hints, the architecture rules, or the build that production gets.

#### Practice rollback, 2026-12-25

On staging, because production has only one version so far. The version before this release (`ce760805`, commit `41b864a`) still sends "you haven't started any" as an error, so it's easy to see which version is answering.

| Time (UTC) | What | Seen |
| --- | --- | --- |
| 04:33:37 | Rolled back to `ce760805` | `get_report_status` as Omar was an error again, 5 times in a row. Sales for January to June still Rs 1,035,895. Smoke check passed. Done in 10 seconds |
| 04:33:47 | Forward again to `95480f09` | The same call was a normal answer, 5 times in a row. Same sales figure. Smoke check passed. Done in 9 seconds |

Nobody had to sign in again, and no data changed. Staging is back on this release.
