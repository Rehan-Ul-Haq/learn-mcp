# Check of step-18-deploy-and-test before commit

Checked on 2026-12-25 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** a Claude Code session on your local clone, with `--run` and `--live`. This is the last of three checks that day, made after the production test run, with the screenshots and the reflection in place.

## 1. What the code found

The tests pass: "Test Files  57 passed (57) / Tests  925 passed (925)" (`step-check.md`).

**One run failed.** The check before this one ended with "`npm test` exited with code 1", without naming the test. The same code then passed twice: in three separate parts, and in this check. I couldn't find the cause; a dropped connection to the Neon dev database is a guess.

25 exceptions. For each one, in the code's own words, then the likely cause:

- [ ] **"no YouTube, Loom, Google Drive or Vimeo link: this step ends a milestone and needs its defence"**. It reads "Defence video: not done yet" (`NOTES.md`, line 4). The defence is pass or fail.
- [ ] **"no `Practice:` line: step 22's scorer reads it (not graded)"**. It reads "Practice: questions not done yet" (`NOTES.md`, line 129).
- [ ] **20 × "Secrets: looks like…"**. Likely false alarms, by where they are:
  - `.dev.vars` (9 hits), `.dev.vars.production` (2) and `.dev.vars.staging` (2) hold your real values. The code confirms "`.dev.vars` (local secrets) is not committed: yes", and `git ls-files` lists only `.dev.vars.example`.
  - `.dev.vars.example` lines 60 and 61, `vitest.config.ts` line 39 and `test/db-url.test.ts` lines 6 and 31 to 33 look like placeholders and made-up test values, as in step 17. Look at them once.
- [ ] **"a schema has an ID field that may let the caller choose the company or user"**. Likely a false alarm, as in step 17. `whoami`'s fields are its answer; its input is "inputSchema: z.strictObject({})" (`src/tools/whoami.ts`, line 24). `src/auth/sso-setup.ts` line 182 is a web page's form, not a tool.
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata="…"` in the WWW-Authenticate header"**. Likely a false alarm, as in steps 13 to 17: Cloudflare refuses the checker's Python client before your Worker runs. The same call today gave 401 with curl and 403 with Python's name.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Evidence found: synced on GitHub on 2026-12-25, 0 commits behind `upstream/main`. The changes don't touch step 18's folder.
- [ ] **All code in the step folder and pushed.** Can't tell yet: the server's code is pushed (`c7bd3d7`), but the code report counts "17 changed or new file(s) not committed yet". One is a script, `scripts/evals-token.ts`; the rest are documents and pictures.
- [ ] **No secrets committed.** Evidence found: "✓ No secret in the 275 files git tracks or would add." (`npm run check:secrets`), and see part 1.
- [ ] **Deployed, and the `/mcp` URL works.** Evidence found: "production is up at https://learn-mcp-step-18.stockroom-16.workers.dev/mcp and asks for its own sign-in." (`npm run smoke -- --env production`).
- [ ] **Tenant isolation: the suite on staging before the release, nothing shared.** Evidence found: "Cross-tenant suite against staging's databases: 22 of 22" (`RELEASE.md`, line 117), and a script that fails when "staging's ${what} is also production's" (`scripts/check-environments.ts`, line 106). The Neon owner password is shared: see part 4.
- [ ] **`VERIFICATION.md` for the released commit.** Evidence found: "All the code checked here is in commit `c7bd3d7`." (`VERIFICATION.md`, line 3), with the oracle and the browser check both at 10 of 10.
- [ ] **Works in claude.ai or Claude Desktop.** Evidence found: "✓ Sara, Sara's company" and 6 more on production (`TEST-PLAN.md`, from line 226).
- [ ] **Works in ChatGPT.** Evidence found: "✓ Omar, Omar's company" and 6 more on production (`TEST-PLAN.md`, from line 226).
- [ ] **Project defence.** Evidence missing: "Defence video: not done yet" (`NOTES.md`, line 4).
- [ ] **`claude.png` and `chatgpt.png`.** Evidence found: both are there, with `claude-2.png`, `claude-3.png` and `chatgpt-2.png`. In `chatgpt.png` the chart shows October above an answer about November; `TEST-PLAN.md` explains it.
- [ ] **`NOTES.md` starts with the live URL.** Evidence found: line 1.
- [ ] **Reflection.** Evidence found: three lines at the end of `NOTES.md`. The second says "we got past it easily": check whether you want to say how.
- [ ] **Tag `step-18-done`, and the form.** Not yet, on purpose: the tag goes on the finished commit.

Then the other leads:

- [ ] **The company comes only from the token.** "const orgId = claims[ORG_CLAIM];", and membership is read again on every request: "const membership = await loadMembership(db, orgId, userId);" (`src/tenant/context.ts`, lines 49 and 55).
- [ ] **Row-level security is forced.** "ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;" (`db/migrations/0017_audit_log.sql`, line 37), with `USING` and `WITH CHECK` on `app.tenant_id`.
- [ ] **The isolation suite attacks.** It removes a member, keeps their token, then expects "await expect(listOrders()).rejects.toThrow();" (`tests/tenancy/cross-tenant.test.ts`, line 514). No test is skipped.
- [ ] **No custom domain.** `NOTES.md` says why (line 37): "I don't have a domain on any of my Cloudflare accounts". The README's instructions ask for one, the checklist doesn't. Check that you're happy to explain it in the defence.

## 3. Not checked

- The tools behind sign-in, by the code: it never signs in.
- The defence video: it doesn't exist yet.
- **Next page** on production: not pressed there, checked on staging.
- Claude Desktop.

## 4. Your decisions

- [ ] Two accepted risks to be ready to explain: the shared Neon owner password, and one Cloudflare token for staging and production (`RELEASE.md`, findings 2 and 3).
- [ ] Whether to say in the reflection how you got past the CI problem.
