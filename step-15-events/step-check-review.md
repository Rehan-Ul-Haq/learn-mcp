# Check of step-15-events before commit

Checked on 2026-12-22 (third run, after the client tests) with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** your project thread, with `--live` but without `--run`: the full suite had just passed on this exact code outside the checker (42 files, 772 tests, version `1b8a648d`), so the checker's typecheck and test rows say "not checked". The second run, with `--run`, found "`npm test` passes: yes" (41 files, 767 tests) before the Claude Code sign-in fix and the Events capability change.

## 1. What the code found

25 exceptions now (32 at the second run): the `Hours:` line and the three reflection lines pass, and the three secret hits from the first version of this review are gone. For each that's left, in the code's own words:

- [ ] **"Files the step asks for: `claude.png` is missing"** and **"`chatgpt.png` is missing"**. Expected: you haven't tested in the clients yet. Add them after the tests in "Triggering each event and confirming it arrived" (`NOTES.md`).
- [ ] **"NOTES.md: no `Practice:` line"**. It reads "Practice: not done yet". Answer the 15 questions on your own, then replace it with your answers (not graded).
- [ ] **"NOTES.md: no YouTube, Loom, Google Drive or Vimeo link: this step ends a milestone and needs its defence"**. Line 4 reads "Defence video: not recorded yet". Record defence 4 and paste its link.
- [ ] **18 × "Secrets: looks like …"**. Looks like a false alarm for committing:
  - the real values are only in `.dev.vars` (lines 10, 39, 48, 53, 54) and `.dev.vars.production` (lines 2, 3), which `git check-ignore` reports as ignored;
  - the tracked hits are the placeholders in `.dev.vars.example` (lines 53, 54), the unreachable stand-in in `vitest.config.ts` (line 25), the made-up URLs in `test/db-url.test.ts` (inherited), and the Standard Webhooks spec's public example secret, used as a fake subscriber's secret in four test files (not a Stripe key);
  Check: nothing to rotate, unless a `.dev.vars` file was ever committed.
- [ ] **"a schema has an ID field … `src/tools/whoami.ts` line 21 (`companyId`) … (`userId`)"** and **"`src/auth/sso-setup.ts` line 182 (`companyId`)"**. False alarms, unchanged since step 13: whoami's fields are its output ("inputSchema: z.strictObject({})", line 20), and the SSO setup page isn't an MCP tool.
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata=\"…\"` in the WWW-Authenticate header"**. A false alarm, as at steps 13 and 14: Cloudflare blocks the checker's `Python-urllib` user agent (error 1010, reproduced with curl and that user agent). With curl's own user agent the live `/mcp` answers 401 naming its resource metadata, and the checker found "It refuses a made-up token: yes".

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced.** Can't tell from the files.
- [ ] **All code in `step-15-events/` and pushed.** Evidence missing: changes not yet committed. Commit and push when you're done.
- [ ] **No secrets committed.** Evidence found: the three `.dev.vars*` files are git-ignored (part 1).
- [ ] **Deployed, `/mcp` works.** Evidence found: version `36c1e9e9` (with `list_recent_events`), 401 to a caller without a token, the hourly schedule and all four queue consumers attached ("Deploy (2026-12-22)" in `NOTES.md`).
- [ ] **Tenant isolation, and the test passes.** Evidence found: "through events: polling, list_recent_events, a forged queue message or a webhook" (`tests/tenancy/cross-tenant.test.ts`), with its control ("the control: the victim polls its own event"), inside the 767 passing tests.
- [ ] **Works in Claude, with the support status in NOTES.md.** Evidence found: "Tested in Claude Code (2026-12-22, `claude.png`)" in `NOTES.md`, with the order Claude Code reported on its own, and the support note for claude.ai and Claude Desktop. Saved as `claude.png`, as the checklist names it.
- [ ] **Works in ChatGPT, with the same note.** Evidence found: "Tested in ChatGPT, as Omar" in `NOTES.md`, with the logs showing `events/list` but no `events/subscribe`, and the fallback finding `SO-261222-W8GWM`. Saved as `chatgpt.png`.
- [ ] **Defence recorded.** Evidence missing.
- [ ] **Screenshots showing an event received.** Evidence missing.
- [ ] **NOTES.md starts with the live URL.** Evidence found (the code checked it).
- [ ] **Reflection.** Evidence found: three lines under "## Reflection" (the code checked them). Claude drafted them in your voice at your request: read them and change what isn't yours.
- [ ] **Tagged `step-15-done`.** Evidence missing.
- [ ] **Submitted through the form.** Can't tell from the files.

Then other leads:

- [ ] **NOTES.md isn't in your own words yet.** Most of it is Claude's draft, for example "Two small events, carrying IDs not records." Rewrite it as you'd explain it in your defence.
- [ ] **A request without `Mcp-Name` is let through.** `src/events/extension.ts`: "if (header === null || header === message.data.params?.name) return null;". Your call (part 4).

## 3. Not checked

- Anything behind sign-in on the live server: events arriving in Claude and ChatGPT, ChatGPT's webhook subscription. Your screenshots and the logs are the evidence.
- The defence video; whether the fork is synced; the form.

## 4. Your decisions

- [ ] Keep letting a missing `Mcp-Name` header through, or refuse it as the spec words it. Record it in `NOTES.md`.
- [ ] What `claude.png` shows, given Claude has no Events support: an event found by `list_recent_events`, plus the support note.
