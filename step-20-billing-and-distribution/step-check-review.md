# Check of step-20-billing-and-distribution before commit

Checked on 2026-12-27 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** a Claude Code session on your local clone, with `--run` and `--live`, on commit `a685b79` plus uncommitted documents and screenshots. After it, only `NOTES.md` changed (the test results), and `claude-3.png` and this review were added.

## 1. What the code found

The tests pass: "Test Files  67 passed (67) / Tests  1073 passed (1073)" (`step-check.md`). So do the typecheck and the architecture check.

23 exceptions. For each one, in the code's own words, then the likely cause:

- [ ] **"no `Practice:` line: step 22's scorer reads it (not graded)"**. It reads "Practice: not done yet" (`NOTES.md`, under `## Practice`).
- [ ] **19 × "Secrets: looks like…"**. Likely false alarms, by where they are:
  - `.dev.vars` (9 hits) and `.dev.vars.production` (2) hold your real values. Git ignores both, no commit has ever held them, and `npm run check:secrets` found "No secret in the 317 files git tracks or would add."
  - `.dev.vars.example` lines 60 and 61 are placeholders ("OWNER_PASSWORD", "WRITTEN_BY_THE_SCRIPT"). Line 87 is new in this step: "STRIPE_SECRET_KEY=", with nothing after it.
  - `vitest.config.ts` line 39 and `test/db-url.test.ts` lines 6 and 31 to 33 are made-up test values, as in step 19.
- [ ] **"a schema has an ID field that may let the caller choose the company or user"**. Likely a false alarm. New in this step: `src/billing/pages.ts` line 175 is the plans page's web form, not a tool. It counts only for an admin: "if (membership?.role !== \"admin\") return fail(403" (line 198). `src/auth/sso-setup.ts` line 182 is also a web form, and `whoami`'s fields are its answer: "inputSchema: z.strictObject({})" (`src/tools/whoami.ts`, line 24).
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata="…"` in the WWW-Authenticate header"**. Likely a false alarm, as in steps 13 to 19: Cloudflare seems to refuse the checker's Python client before your Worker runs. The same call with curl gave 401 and named the resource metadata, and both apps signed in.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Evidence missing: 13 commits behind `upstream/main`. In this step's folder they change only the README's practice questions.
- [ ] **All code in the step folder and pushed.** Not yet: 6 commits aren't pushed, and the notes, screenshots, `DISTRIBUTION.md`, `CHANGELOG.md` and these two reports aren't committed.
- [ ] **No secrets committed.** Evidence found: see part 1.
- [ ] **Deployed, and the `/mcp` URL works.** Evidence found: it answered 401 to curl today, and both apps used it.
- [ ] **Stripe in test mode only, and the webhook verifies signatures.** Evidence found: "if (event.livemode) return { ok: false, reason: \"live_mode\" };" (`src/billing/stripe.ts`, line 68). A false signature got 400 from the live server.
- [ ] **Billing tests.** Evidence found, all in `test/billing-attacks.test.ts` unless named:
  - non-admin: "is refused at every door, and so is an admin demoted a moment ago" (line 33);
  - wrong company: "changes A's plan and never B's, wherever B's ID is written";
  - duplicates: "changes the plan once, at the same moment or later" (line 81);
  - out of order: "doesn't undo the newer one" (line 99);
  - concurrent calls: "can't go past the limit: with five left, exactly five run" (line 115);
  - cancellation: "a queued import stops at its next order: what was saved stays, and nothing more is" (`test/billing-cancellation.test.ts`, line 62).
- [ ] **An upgrade from the chat through a URL-mode elicitation (or the link fallback), and a costly action asks first.** Evidence found. The confirmation ran in both apps (`chatgpt-2.png` shows it). `upgrade_plan` ran in Claude and gave the link fallback (`claude-3.png`), and the audit log has the call. In ChatGPT, the upgrade used the plans link in the limit message. The URL-mode elicitation itself has only been run by tests: "opens our page by URL-mode elicitation, and says upgraded only after Stripe's webhook" and "gives an app without URL elicitation the same page as a plain link" (`test/upgrade-plan.test.ts`, lines 25 and 56).
- [ ] **`DISTRIBUTION.md`.** Evidence found: the checklist, both drafts, the test account plan and the pictures. 20 items are still open there, and the step doesn't ask you to submit.
- [ ] **Tenant isolation: plans and limits are per company.** Evidence found: "// Another company is untouched." followed by "expect(await used(other, \"tool calls\")).toBe(1);" (`test/plan-limits.test.ts`, lines 54 and 56). Live, Omar was on Free after Sara had paid.
- [ ] **Works in claude.ai or Claude Desktop.** Evidence found: `claude.png`, `claude-2.png`, `claude-3.png`.
- [ ] **Works in ChatGPT.** Evidence found: `chatgpt.png`, `chatgpt-2.png`.
- [ ] **Screenshots: a limit reached, and `get_my_plan` after an upgrade, in both apps.** Evidence found: `claude.png` and `chatgpt.png` each show the refusal and then Pro. No email or other chats are visible. They are small (412 and 446 pixels wide), so check that a grader can read them.
- [ ] **`NOTES.md` starts with the live URL.** Evidence found: line 1.
- [ ] **Reflection.** Evidence found: the three lines at the end of `NOTES.md`. "how to integrate Stripe" is short. You could add one thing you now understand.
- [ ] **Tag `step-20-done`, and the form.** Not yet, on purpose: the tag goes on the finished commit.

Then the other leads:

- [ ] **The company comes only from the token.** "const orgId = claims[ORG_CLAIM];", and membership is read again on every request: "const membership = await loadMembership(db, orgId, userId);" (`src/tenant/context.ts`, lines 49 and 55). For Stripe it comes from our own record: "await companyForCheckout(sessionId)" (`src/billing/webhook.ts`, line 60).
- [ ] **The new tables force row-level security.** "ALTER TABLE company_plans FORCE ROW LEVEL SECURITY;" and the same for the other two company tables (`db/migrations/0018_billing.sql`, lines 98, 104 and 110). `plans` has no `org_id`, because it is one price list for everyone, and the connector can only read it.
- [ ] **Placeholders in the config.** "authDb: \"REPLACE_WITH_STAGING_D1_ID\"" and three more (`cloudflare.config.ts`, the staging part only). The production IDs are real. `NOTES.md` says there is no staging.
- [ ] **In your own words.** I can't tell from the files. Read "What I built and how to run it" and "My decisions" once, and change what you wouldn't say yourself.

## 3. Not checked

- The tools behind sign-in, by the code: it never signs in.
- `upgrade_plan` in ChatGPT, and the plans page's Manage billing button, on the live server.
- Claude Desktop, and either app on a phone.
- `npm test` against a new, empty Neon branch: the tests ran on your step-20-dev branches.

## 4. Your decisions

- [ ] Whether to replace the screenshots with sharper originals.
- [ ] Whether an empty staging setup in this step is fine for you (`NOTES.md`, My decisions).
- [ ] The practice answers (`NOTES.md`). They aren't graded.
