# Check of step-17-testing-and-observability before commit

Checked on 2026-12-23 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** a Claude Code session on your local clone, with `--run` and `--live` (typecheck, the full test suite, the architecture check and the live `/mcp` URL). The tests ran after the CI rerun finished, because both use the same dev database.

## 1. What the code found

The tests pass: "Test Files  57 passed (57) / Tests  914 passed (914)" (`step-check.md`).

27 exceptions. For each one, in the code's own words, then the likely cause:

- [ ] **"`claude.png` is missing"**, **"`chatgpt.png` is missing"**. Not taken yet.
- [ ] **"`VERIFICATION.md` is missing"**. Expected: it comes after your oracle and the browser check (instruction 8).
- [ ] **"NOTES.md: no `Hours:` line with numbers"**. The line reads "Hours: total ___" (`NOTES.md`, line 3).
- [ ] **"NOTES.md: no `Practice:` line: step 22's scorer reads it (not graded)"**. It reads "Practice: not done yet" (`NOTES.md`, line 155).
- [ ] **Three empty reflection lines** (`NOTES.md`, lines 159 to 161). Yours to write.
- [ ] **16 × "Secrets: looks like…"**. Likely false alarms, by where they are:
  - `.dev.vars` (7 hits) and `.dev.vars.production` (2) hold your real values. The code confirms "`.dev.vars` (local secrets) is not committed: yes", and `git ls-files` lists only `.dev.vars.example`.
  - `.dev.vars.example` lines 59 and 60, `vitest.config.ts` line 39 and `test/db-url.test.ts` lines 6 and 31 to 33 look like placeholders and made-up test values, as in step 16. Look at them once.
- [ ] **"a schema has an ID field that may let the caller choose the company or user"**. Likely a false alarm, as in step 16. `whoami`'s fields are its answer; its input is "inputSchema: z.strictObject({})" (`src/tools/whoami.ts`). `src/auth/sso-setup.ts` line 182 is a web page's form, not a tool, and it checks "Only an admin of this company can set up its single sign-on." (line 227).
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata` … in the WWW-Authenticate header"**. Likely a false alarm, as in steps 13 to 16: Cloudflare refuses the checker's Python client before your Worker runs. The same call with curl today answered "HTTP/2 401" with "www-authenticate: Bearer resource_metadata=…", and a made-up token got 401.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Evidence missing: your fork is 4 commits behind `upstream/main`. They change docs, the ranking and the root README, not step 17's folder.
- [ ] **All code in the step folder and pushed.** Evidence found: "Everything is committed: yes" (`step-check.md`), and `main` matches `origin/main`. The two check reports are new since then.
- [ ] **No secrets committed.** Evidence found: see part 1.
- [ ] **Deployed, `/mcp` works.** Evidence found: "Live server: https://learn-mcp-step-17.stockroom-16.workers.dev/mcp" (`NOTES.md`, line 1), and the 401 above.
- [ ] **Tests pass in CI.** Evidence found: run 51283670404 on commit `2bea635` passed on its second attempt, both jobs. The first attempt failed in "Tenant isolation suite", because your computer was running the same tests on the same database.
- [ ] **Evals: automated run.** Evidence found: "Choice: 30 of 30 (pass mark 27). Live: 9 of 9." (`evals/results-api-after-changes.md`, line 5), and the first run, 29 of 30, is kept.
- [ ] **Evals: manual pass.** Evidence missing: "| Passed | of 30 | of 30 | of 30 |" (`evals/results-manual.md`, line 14) is blank.
- [ ] **The cross-tenant suite runs in CI on every push.** Evidence found: its own step, "Tenant isolation suite", in `.github/workflows/step-17-ci.yml`, passed in that run.
- [ ] **`ARCHITECTURE.md`, the check in CI, and the planted failure in `NOTES.md`.** Evidence found: "✗ Rule 1b: only src/db/ imports a database driver, types included" (`NOTES.md`, line 84), and the CI step "Architecture check".
- [ ] **`VERIFICATION.md` and the oracle.** Evidence missing: `verification/oracle.md` still says "TO DECIDE" for the match rule and the driver, its answers are blank, and there is no `verification/browser/`.
- [ ] **Works in Claude, works in ChatGPT.** Evidence missing: no screenshot or note of a call from either app yet.
- [ ] **Screenshots: passing CI, eval results, a trace of a call from Claude or ChatGPT.** Evidence missing. The trace described in `NOTES.md` is "One `list_orders` call from the Claude API", so it doesn't count for this item.
- [ ] **`NOTES.md` starts with the live URL.** Evidence found: line 1.
- [ ] **Reflection.** Evidence missing: lines 159 to 161 are empty.
- [ ] **Tagged and pushed.** Not yet, and rightly so.
- [ ] **Form updated.** Can't tell from the files.

Then the other leads:

- [ ] **One sentence in `NOTES.md` is wrong.** Quote: "Each test makes its own companies, so CI and my computer don't mix" (line 96). `tests/tenancy/cross-tenant.test.ts` uses fixed companies ("demo_margalla_supplies", "retailer_test", lines 29 and 30), and today CI and your computer did mix: both runs failed, and both passed when run one at a time.
- [ ] **The isolation test leaves its document behind when it fails.** In `tests/tenancy/cross-tenant.test.ts`, the `DELETE FROM policy_documents` (line 237) comes after the checks and isn't in a `finally`. Check: should it clean up even when a check fails?
- [ ] **Nothing stops two runs from sharing the dev database.** The workflow says "The integration tests share one dev database, so one run at a time", but that covers only CI, not your computer.
- [ ] **"What I built" is empty.** Only the commands are under "## What I built and how to run it" (`NOTES.md`, line 7).
- [ ] **`SECURITY.md` still describes step 16.** Its title is "threat model (step 16)", and your notes say why. Check: do you want one line at the top saying what step 17 changed?

## 3. Not checked

- The tools behind sign-in (the checker never signs in), what the widgets look like, and the values of the deployed secrets.
- Whether your fork's form response is up to date.

## 4. Your decisions

- [ ] Add a lock so that only one integration run uses the dev database at a time, and make the test clean up after a failure?
- [ ] Which oracle cases, which match rule and which browser driver (`verification/oracle.md`).
- [ ] Copy the sorting fix to steps 15 and 16? Both are tagged and live, and `NOTES.md` says they have the mistake.
- [ ] Load Omar's policies (this needs step 16's old test companies deleted from step 17's live databases first), or record that policy search doesn't work for Omar.
