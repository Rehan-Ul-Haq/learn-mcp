# Check of step-16-security-hardening before commit

Checked on 2026-12-22 with the work-checker skill (second run, after the screenshots, the NOTES.md rewrite and the SECURITY.md citation fix). Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** a Claude Code session on your local clone, with `--run` and `--live` (typecheck, the full test suite and the live `/mcp` URL).

## 1. What the code found

21 exceptions. For each one, in the code's own words, then the likely cause:

- [ ] **"NOTES.md: no `Practice:` line: step 22's scorer reads it (not graded)"**. Your line reads "Practice: not done yet" (`NOTES.md`, line 122), and your decision is recorded: "Practice questions later. They aren't graded; I'll answer them before step 22" (line 66). Nothing to fix now.
- [ ] **17 × "Secrets: looks like a Postgres connection string with a password"** (one is "looks like a secret assigned in code or config"). Likely false alarms, by where they are:
  - `.dev.vars` (lines 10, 39, 48, 53, 54) and `.dev.vars.production` (lines 1, 2) hold your real values, but both files are git-ignored and untracked: `git status` doesn't list them. Never commit them.
  - `.dev.vars.example` lines 59 and 60 are placeholders (the password parts read `OWNER_PASSWORD` and `WRITTEN_BY_THE_SCRIPT`).
  - `vitest.config.ts` line 25 is the deliberate dead-end address the tests fall back to, and `test/db-url.test.ts` lines 6 and 31 to 33 are made-up fixtures.
  - `step-check-review.md` line 13 (three hits) was the previous version of this review, which quoted those placeholders word for word. This version describes them instead, so the next run won't flag it.
- [ ] **"a schema has an ID field that may let the caller choose the company or user"** (`src/auth/sso-setup.ts` line 182, `src/tools/whoami.ts` line 25). Your decision is recorded: "The `/sso-setup` page's `companyId` is fine" (`NOTES.md`, line 65). `whoami`'s fields are its output; its input is `z.strictObject({})` (line 24).
- [ ] **"The live server (--live): it answered HTTP 403, not 401"** and **"no `resource_metadata` … in the WWW-Authenticate header"**. Likely a false alarm, as in steps 13 to 15: Cloudflare refuses the checker's `Python-urllib` client before the Worker runs. A normal client gets "HTTP/2 401" with "www-authenticate: Bearer resource_metadata=…" (your curl today). The checker's other live checks passed: "The live server refuses a call without sign-in: yes" and "It refuses a made-up token: yes".

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Can't tell from the files: check in GitHub Desktop.
- [ ] **All code in `step-16-security-hardening/` and pushed.** Evidence missing for the last changes: "8 changed or new file(s) not committed yet" (`step-check.md`): NOTES.md, SECURITY.md, the four screenshots and the two check reports. The code itself is already committed.
- [ ] **No secrets committed (`.dev.vars.example` only).** Evidence found: the secret-shaped strings are in untracked, ignored files or are placeholders and fixtures (part 1); `test/secrets.test.ts` checks logs and tool results. Check the changes list before committing.
- [ ] **Deployed, `/mcp` works.** Evidence found: "Live server: https://learn-mcp-step-16.stockroom-16.workers.dev/mcp" (`NOTES.md`, line 1); "Deployed: version `f3669955`, then `43b78d16` after the audit fix" (Setup and resources); the 401 above.
- [ ] **SECURITY.md with each fix and the test that proves it, tests pass.** Evidence found: "Test Files  49 passed (49) / Tests  866 passed (866)" (`step-check.md`); `test/security-md.test.ts` checks every risk names its proof. The 107 source citations were re-pointed today, and section 6 now says how its paragraphs read: "each risk's first paragraph describes the server as it was when this threat model was written" (`SECURITY.md`, line 85).
- [ ] **Destructive tools confirm through elicitation, with the fallback; changed, expired and cross-company confirmations refused.** Evidence found: `test/confirm.test.ts` "refuses a requestState that was changed", "refuses a requestState after 5 minutes", "refuses a requestState replayed by an admin of another company", and the fallback test; your Claude screenshot (`claude-2.png`) shows the form.
- [ ] **Tenant isolation in SECURITY.md (guessed IDs, injected company names, shared caches; stale authority), each with a passing test.** Evidence found: R12 and R6, with `tests/tenancy/cross-tenant.test.ts` "with a guessed order ID, in either database" and "through its settings, or their cached copy in KV", `test/tenant-context.test.ts` "is refused by every tool", and the removal and demotion tests in `test/sales-report-workflow.test.ts`, `test/events.test.ts` and `test/import-consumer.test.ts`.
- [ ] **Works in Claude.** Evidence found: `claude.png` and `claude-2.png`, and the Claude column of "Claude and ChatGPT support" (`NOTES.md`, line 71 on).
- [ ] **Works in ChatGPT.** Evidence found: `chatgpt.png` and `chatgpt-2.png`, and the ChatGPT column of the same table.
- [ ] **Screenshots showing a refused request, the injection test passing, and the server working in both.** Partly: the server working in both is shown, and Claude's declined invite and the audit log show refusals inside the chat. Evidence missing: a picture of the wrong-token refusal (`HTTP/2 401`) and of "Tests  6 passed (6)" from `test/injection.test.ts`. You have both as text in your terminal; take one screenshot of them (for example `terminal.png`) and add it to the folder.
- [ ] **NOTES.md starts with the live `/mcp` URL.** Evidence found: line 1.
- [ ] **Reflection: three lines.** Evidence found: lines 126 to 128, in your shortened wording.
- [ ] **Tagged `step-16-done` and pushed.** Evidence missing: not tagged yet. Tag the commit that holds everything above.
- [ ] **Submitted through the form, or your response updated.** Can't tell from the files.

Then any other lead:

- [ ] **NOTES.md now reads in your voice**, drafted with Claude from what you did and decided, and checked by you. Read it once more and change any sentence you wouldn't say yourself; the Board will ask you about it.
- [ ] **One log line still logs a message.** `events.subscribe_refused` logs `{ reason: ourRefusal(error) }` (`src/events/extension.ts`), and the comment says it's only ever this server's own refusal text. Check you're comfortable with that.

## 3. Not checked

The tools behind sign-in beyond your screenshots (the checker never signs in), the deployed secrets' values (only their names were listed earlier), and whether your fork is synced.

## 4. Your decisions

- [x] `/sso-setup`'s `companyId`: accepted, recorded in `NOTES.md` line 65.
- [x] Practice questions: later, before step 22, recorded in `NOTES.md` line 66.
- [ ] Add the terminal screenshot (401 and injection test), then commit, tag `step-16-done`, push, and update the form.
