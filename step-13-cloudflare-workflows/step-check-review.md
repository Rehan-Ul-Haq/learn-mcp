# Check of step-13-cloudflare-workflows before commit

Checked on 2026-12-22 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** the Code tab in the learner's local clone, with `--run --live` (self-test: 38 of 38 passed).

## 1. What the code found

19 exceptions. For each one, in the code's own words, then the likely cause:

- [ ] **"NOTES.md: no `Hours:` line with numbers (layout in docs/notes-template.md)"**. Likely because the line still reads "Hours: total (fill in)" (`NOTES.md`, line 3); check: fill in `in class ___ · at home ___ · total ___`.
- [ ] **"NOTES.md: no `Practice:` line: step 22's scorer reads it (not graded)"**. Likely because the practice questions aren't answered yet: "(My answers to the practice questions.)" under `## Practice` (`NOTES.md`, line 150); check: answer the 15 questions without AI, then add the `Practice: 1 B, 2 D, …` line.
- [ ] **14 × "Secrets: looks like a Postgres connection string with a password …"** and **"looks like a secret assigned in code or config"**. Looks like a false alarm for committing: the real ones are in `.dev.vars` (lines 10, 39, 46, 51, 52) and `.dev.vars.production` (lines 1, 2), which `git check-ignore` reports as ignored, so they can't be committed. The hits in tracked files are placeholders or test strings: "postgresql://neondb_owner:OWNER_PASSWORD@ep-zzzz-zzzz.REGION…" (`.dev.vars.example`, lines 53 to 54), "postgresql://missing:missing@127.0.0.1:9/missing" (`vitest.config.ts`, line 25), "s3cret-Pa55word@ep-test-123…" (`test/db-url.test.ts`, line 6). Check: nothing to rotate, unless you ever committed a `.dev.vars` file.
- [ ] **"a schema has an ID field that may let the caller choose the company or user: … `src/tools/whoami.ts` line 21 (`companyId`) … (`userId`)"**. Looks like a false alarm: those fields are in whoami's `outputSchema`, and its input is "inputSchema: z.strictObject({})" (`src/tools/whoami.ts`, line 20).
- [ ] **"… `src/auth/sso-setup.ts` line 182 (`companyId`)"**. Looks like a false alarm: it is the SSO setup page's form body, not an MCP tool, and the action checks the signed-in user right away: "if (!companies.some((c) => c.id === companyId)) return fail(403, …)" (`src/auth/sso-setup.ts`, line 227). Inherited unchanged from earlier steps.
- [ ] **"The live server (--live): it answered HTTP 403, not 401"** and **"no `resource_metadata="…"` in the WWW-Authenticate header"**. Likely because Cloudflare's edge refuses the checker's `Python-urllib` User-Agent (error code 1010) before the request reaches the Worker: the same POST with another User-Agent answered 401 with `www-authenticate: Bearer resource_metadata="https://learn-mcp-step-13.rehan-panaversity.workers.dev/.well-known/oauth-protected-resource/mcp"`. Step 12's report has the same two lines. Check: Claude and ChatGPT both signed in today, so clients get the 401.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Can't tell from the files: the latest merge from upstream in the log is older than this step; check **Fetch origin** and the upstream sync in GitHub.
- [ ] **All code in `step-13-cloudflare-workflows/` and pushed.** Evidence partly found: the code is committed ("2f1994e Add sales report tools and tests for background report generation"); `NOTES.md`, `claude.png`, `chatgpt.png`, `chatgpt-2.png` and `step-check.md` aren't committed yet, and nothing is pushed or tagged.
- [ ] **No secrets committed (`.dev.vars.example` only).** Evidence found: `.dev.vars`, `.dev.vars.production` and `.dev.vars.ai` are git-ignored; `hyperdrive.json` was deleted.
- [ ] **Deployed, and the `/mcp` URL works.** Evidence found: "Live server: https://learn-mcp-step-13.rehan-panaversity.workers.dev/mcp" (`NOTES.md`, line 1), answering 401 to a client without a token (see the 403 lead above).
- [ ] **Tenant isolation: every Workflow run carries the tenant envelope, and status and approval tools refuse another company's runs.** Evidence found: "tenant: tenantEnvelopeSchema," (`src/reports/params.ts`, line 37) and "if (!parsed.success || parsed.data.reportId !== event.instanceId) {" (`src/reports/workflow.ts`, line 81); the cross-tenant suite attacks with a planted victim report: "get_report_status: [{}, { report_id: victimReport }]," and "approve_report: [{ report_id: victimReport }]," (`tests/tenancy/cross-tenant.test.ts`, lines 181 to 182), expecting an error for approve_report (line 213); "shows a report only to its starter and the company's admins" (`test/report-tools.test.ts`, line 137).
- [ ] **Authority at run time: a test demotes the approver between approval and publish, and the report is not published.** Evidence found, twice: "is refused, not published, when the approver is demoted between approval and publish" (`test/sales-report-workflow.test.ts`, line 251) and, end to end through the tools with the real one-minute pause, "is not published when the approver is demoted during the pause before publishing" (`test/report-tools.test.ts`, line 194). The re-check: "approver.role !== \"admin\"" (`src/reports/workflow.ts`, line 203).
- [ ] **Works in claude.ai or Claude Desktop.** Evidence found: `claude.png` (start, check until built, approve) and the "Tested in Claude and ChatGPT" section of `NOTES.md`.
- [ ] **Works in ChatGPT.** Evidence found: `chatgpt.png` and `chatgpt-2.png` (start, check, approve, then published at 12:25:12 PKT), checked against the row in Omar's database (published, 138 orders, 2,099,855.00).
- [ ] **Screenshots committed as `claude.png` and `chatgpt.png`.** Evidence found in the folder; not committed yet. Check them for anything private before committing (they show report IDs and the connector name, no emails).
- [ ] **NOTES.md starts with the live `/mcp` URL.** Evidence found (line 1).
- [ ] **Reflection: three lines in your own words.** Evidence found: "- What I learned: when a job involves multiple stages and a person is involved, rather than a single tool call, we use Cloudflare's Workflows." (`NOTES.md`, line 156). These are your words, lightly tidied; check they still say what you mean.
- [ ] **Tagged `step-13-done` and pushed.** Evidence missing: not tagged yet.
- [ ] **Submitted through the form, or the response updated.** Can't tell from the files.

Then any other lead:

- [ ] **A flaky test run.** In one of four full runs, `npm test` failed 4 tests in `test/sales-report-workflow.test.ts` ("❯ test/sales-report-workflow.test.ts (8 tests | 4 failed)", first "× reads the year in pages, saves totals that match the oracle, waits for approval and publishes 10183ms"); the other three full runs, and every run of that file alone, passed, including the last two full runs in a row. The failing run's full error wasn't captured. Likely because of load (36 test files in parallel against small Neon computes); the test plugin's `modify()` also says "Retrying the test may resolve the issue" when it can't set up a run. Check: if it happens again, save the full `npm test` output and look at the first error.
- [ ] **NOTES.md: whose words.** Much of `NOTES.md` was drafted by Claude in your voice at your request (the decisions, the explanations of each step). The template says "Claude may help you set up the headings, but the answers are yours". Check: read each section and change anything you wouldn't say, or couldn't defend at step 15's defence.
- [x] **A leftover report in the shared database.** Report `f22eacef` (Omar's company) was stuck at `running` in the shared production database, because it was started just before his company moved to its own database. Decided: closed as `failed` with the reason "The run stopped: the company moved to its own database while this report was being built. Start a new report.", and recorded under `## My decisions` in `NOTES.md`.
- [ ] **Two reports for the same year.** Sara and Omar each have a second 2026 report waiting for approval (`a3b80da2`, `80c5f170`); only one report can be *building* at a time, by design. They will expire after 7 days. Check: is that the behaviour you want to defend, or should a second report for a year that already has a published one be refused?

## 3. Not checked

- The tools behind sign-in, by the checker (it never signs in): covered by the screenshots and the rows checked in both production databases.
- The deployed `BETTER_AUTH_SECRET` (uploaded with the deploy, never shown).
- The practice answers and the hours (not written yet).
- No defence video is needed: step 13 isn't a milestone (the next is step 15).

## 4. Your decisions

- [x] `Hours:` filled in ("Hours: total 3"). Practice: "Not done yet." (`NOTES.md`); the checker keeps flagging the missing `Practice:` line until it is (not graded).
- [ ] Read `NOTES.md` end to end and change anything that isn't how you'd say it.
- [x] The leftover `f22eacef` report: closed as failed, recorded in `NOTES.md`.
- [ ] A second report for the same year: keep the current rule (one building at a time) or tighten it; record the choice under `## My decisions`.
- [ ] Then commit the remaining files in GitHub Desktop, tag `step-13-done`, **Push origin**, and update the form with step 13 and its live URL.
