# Check of step-14-tasks before commit

Checked on 2026-12-22 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** the project thread, with `--run --live` (selftest 38/38 first). Typecheck passed; `npm test`: 38 files, 611 tests, all passed.

## 1. What the code found

18 exceptions. For each one, in the code's own words, then the likely cause:

- [ ] **"it answered HTTP 403, not 401: clients only start sign-in on a 401"** and **"no `resource_metadata="…"` in the WWW-Authenticate header"**. Likely because Cloudflare blocks Python's default user agent before the request reaches the Worker: the same URL with `-A "Python-urllib/3.12"` returned `403` and the body `error code: 1010`, and with `curl/8.7.1` returned `401` with `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-14.rehan-panaversity.workers.dev/.well-known/oauth-protected-resource/mcp"`. Step 13's URL does the same (`403` for Python). This is the known issue in `learning/grading.md` Part 4, item 0. Check the second Cloudflare account's bot settings in the dashboard (Security → Bots) if a grader's script uses Python's default client.
- [ ] **"looks like a Postgres connection string with a password"** (13 hits) and **"looks like a secret assigned in code or config"** (1 hit). Likely false alarms for the repo: the real ones are in `.dev.vars` (lines 10, 39, 46, 51, 52) and `.dev.vars.production` (lines 1, 2), which `git check-ignore` lists as ignored and `git log --all` shows were never committed. The rest are placeholders (`.dev.vars.example` lines 53 and 54: `OWNER_PASSWORD`, `WRITTEN_BY_THE_SCRIPT`), the test stand-in `postgresql://missing:missing@127.0.0.1:9/missing` (`vitest.config.ts`, line 25) and fakes (`test/db-url.test.ts`, lines 6 and 31 to 33: `s3cret-Pa55word`). Check: nothing to rotate unless one of these files was shared elsewhere.
- [ ] **"a schema has an ID field that may let the caller choose the company or user"**: `whoami.ts` line 21 is in `outputSchema` (`companyId: z.string()` under `outputSchema: z.object({`), not the tool's input (`inputSchema: z.strictObject({})`). `sso-setup.ts` line 182 (`const companyOnly = z.object({ companyId: … })`) is the body of the admin SSO setup page from step 4, not an MCP tool, unchanged since step 13. Likely false alarms; check that the SSO page still refuses a company the signed-in admin doesn't belong to (step 4's tests).
- [ ] **"no `Practice:` line: step 22's scorer reads it (not graded)"**. `NOTES.md` line 81 says "Not done yet." Run the practice-questions skill for step 14 when you want the line.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Evidence found: `git rev-list --count HEAD..upstream/main` after `git fetch upstream` is `0`.
- [ ] **All code in `step-14-tasks/` and pushed.** Evidence found for committed: every new file is tracked (`db/migrations/0015_report_periods_and_tasks.sql`, `src/tasks/extension.ts`, `test/report-tasks.test.ts`, …), and `git diff HEAD -- step-14-tasks` is empty for code. Evidence missing for pushed: `git status -sb` says `main...origin/main [ahead 2]`, and `NOTES.md`, the eight screenshots and these two reports aren't committed yet.
- [ ] **No secrets committed.** Evidence found: the code's Git table ("`.dev.vars` (local secrets) is not committed: yes"), and `hyperdrive.json` isn't on disk.
- [ ] **Deployed to my own Cloudflare account and `/mcp` works.** Evidence found: `NOTES.md` line 1 and the deploy line ("version `3682272b`, to the second Cloudflare account"); curl got 401 with `resource_metadata`. See the 1010 note above for Python clients.
- [ ] **Tenant isolation: another company's task ID is refused by `tasks/get` and by cancel.** Evidence found: `test/report-tasks.test.ts` line 164, "refuses another company's and a colleague's task ID, and a made-up one, with -32602" (it also asserts the owner's run is `not.toBe("terminated")`), and `tests/tenancy/cross-tenant.test.ts` line 367, "through the Tasks methods, with the ID of one of its tasks". The lookup that makes it so: `TASK_REPORT_SQL, [ctx.orgId, taskId, ctx.userId]` (`src/tasks/extension.ts`, line 133).
- [ ] **Authority at run time: the user removed while the task waits in `input_required` is cancelled.** Evidence found: `test/report-tasks.test.ts` line 258, "cancels the task, with the reason, when its user is removed from the company while it waits"; the re-check: `const starter = await loadMembership(this.env.AUTH_DB, orgId, userId);` inside `step.do("check confirmation", …)` (`src/reports/workflow.ts`, lines 184 and 185).
- [ ] **Works in claude.ai or Claude Desktop, or NOTES records the support status.** Evidence found: `NOTES.md` line 71 onward: "In my tests **neither client declared the Tasks extension**", with the matrix and the README's claim. Can't tell from the files whether your Claude plan should have Tasks (the README says Pro, Max and Ultra): if it should, that's worth a line.
- [ ] **Works in ChatGPT, with the same exception.** Evidence found: the ChatGPT bullet in `NOTES.md`'s "Tested in Claude and ChatGPT" section, figures matching the oracle.
- [ ] **Screenshots `claude.png` and `chatgpt.png`, a report task running and finishing, or a note on support.** Evidence found: eight files in the folder, and the support note. Can't tell from the files that nothing private is left: you replaced `claude.png` to remove the `whoami` email; check `claude-2.png` and `chatgpt*.png` once more.
- [ ] **NOTES.md starts with the live `/mcp` URL.** Evidence found: line 1, `Live server: https://learn-mcp-step-14.rehan-panaversity.workers.dev/mcp` (the code: "The URL is this step's Worker: yes").
- [ ] **Reflection, three lines in my own words.** Evidence found: lines 85 to 87. Lead: line 86 reads "What was hard: nothing was hard." The item asks for "what was hard and how you got past it"; step 14 had real snags you could name in your words (the retailer Hyperdrive timing out until its Neon compute woke, the new Neon project starting empty). Your call.
- [ ] **Tagged `step-14-done` and pushed.** Evidence missing: the code says "not tagged yet".
- [ ] **Submitted through the form, or response updated.** Can't tell from the files.

Then any other lead:

- [ ] **NOTES layout vs `docs/notes-template.md`.** The template's heading is `## What I built and how to run it`; `NOTES.md` line 32 is `## What I built (prompts 3 to 5)` and has no "how to run it" part (the commands: `npm run dev`, `npm test`, `npm run deploy`, `npm run db:migrate:all`). The template's Hours line is "in class ___ · at home ___ · total ___"; line 3 is `Hours: total 2` (step 13 used the same form).
- [ ] **Whose words.** `learning/grading.md` Part 5 asks for "In my words … Drafted by me." Most of `NOTES.md` (lines 8 to 77) was drafted by Claude in this thread; line 10 starts "Step 13 built the sales report as a Cloudflare Workflow, …". Check you can say each part yourself, and rewrite what doesn't sound like you.
- [ ] **Test record as a table.** Part 5 asks for "a test table with real results and dates". `NOTES.md` line 60 onward is a dated list ("`npm test` (2026-12-22): **38 files, 611 tests, all passed**"), not a table.
- [ ] **Cancelling in a client.** `NOTES.md` "My decisions" records that no client can cancel today, because neither declares Tasks and the README's fallback has no cancel tool. That is a design call to be ready to defend.

## 3. Not checked

The screenshots' contents (only that they exist), whether your Claude plan has Tasks, the deployed `BETTER_AUTH_SECRET` (set from a deleted file), and the form. Run separately: `git archive HEAD step-14-tasks`, then `npm ci` and `npm run typecheck` on that copy: both clean, and no `.dev.vars*` or `hyperdrive.json` in it.

## 4. Your decisions

- [ ] Whether to rewrite the Reflection's "what was hard" line with a real snag (`NOTES.md`).
- [ ] Whether to rename `## What I built (prompts 3 to 5)` to the template's heading and add "how to run it" (`NOTES.md`).
- [ ] Whether to turn the test record into a table (`NOTES.md`).
- [ ] Whether to change the Cloudflare bot settings so Python clients get the 401 (dashboard, by hand).
