# Check of step 21

Checked on 30 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading, each with its place in the files.

**Where it ran:** the project thread, with `--run` and `--live`. The typecheck, the architecture check and all 584 tests passed.

## 1. What the code found

18 exceptions, in four groups:

- [ ] **The defence and demo videos are missing** (2 exceptions). `NOTES.md` says "not done yet" for both. The defence is pass or fail.
- [ ] **"no `Practice:` line"** (1). `NOTES.md` says "Practice: not done yet". It isn't graded.
- [ ] **"Secrets: looks like …"** (12). Seven are in `.dev.vars`, `.dev.vars.staging` and `.dev.vars.production`, which git ignores; `git log --all` finds no commit of them. The other five are invented values, in `vitest.config.ts` (line 38) and `test/db-url.test.ts`.
- [ ] **Three likely false alarms** (3). The ID fields in `src/tools/whoami.ts` are in its output; its input is empty. "HTTP 403, not 401" and "no `resource_metadata`" come from Cloudflare blocking the checker's Python client. The same call with `curl` gets `HTTP/2 401` and a `www-authenticate` header that names the resource metadata.

## 2. Claude's review, item by item

| Submission checklist | Evidence |
| --- | --- |
| Fork synced | Merged with the bootcamp on 29 December 2026 |
| Code in the step folder, and pushed | The code is that of commit `8580f62`. Later commits change only documents |
| No secrets committed | See part 1 |
| Deployed, and `/mcp` works | Production answers 401 without a token, and passed its smoke check after the release |
| Tenant isolation | "a run for another company's order number finds nothing and stops" (`test/reminders.test.ts`, line 204), "refuses a requestState replayed by a manager of another company" (`test/confirm.test.ts`, line 163), and oracle cases O13 and O14. The company is set in one place, `src/db/tenant.ts`, line 64 |
| Works in Claude and in ChatGPT | `claude.png`, `chatgpt.png`, and the client's trial, which used both |
| Three screens in each app | ChatGPT: stock table, reorder form and order card. Claude: stock table, dashboard and order card |
| Core rows and two extras | "How each Core row is met" and "The extras I chose" in `NOTES.md` |
| Architecture, evaluation, setup, demo script and price | A section for each in `NOTES.md` |
| `VERIFICATION.md` | All four levels, for commit `8580f62` |
| `CLIENT.md` | Interview, proposal, price, the trial of 29 December 2026, and his five tests, all passed |
| Required reading, with a price per result | `NOTES.md`: "$20 for each monthly stock and reorder report, checked by me" |
| Reflection | Three lines at the end of `NOTES.md` |
| Defence and demo video | **Missing** |

Other leads:

- [ ] **Two misses in the app runs**, both recorded in `NOTES.md`: ChatGPT didn't open the dashboard for `dash-1`, and Claude opened the dashboard instead of the form for `reorder-1`.
- [ ] **The reminders while email is off.** They only show in the app. `NOTES.md` says so under "Known limits".
- [ ] **The business answers on the release.** 11 of 14 matched. `VERIFICATION.md` traces the other three to one sale recorded after the answers were worked out.

## 3. Not checked

The tools behind sign-in on production, where nobody has signed up yet, and a fresh clone with an empty database.

## 4. Decisions still open

- [ ] When to record the defence and the demo video.
