# Check of step 21 before commit

Checked on 29 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** the project thread, with `--run` and `--live`.

## 1. What the code found

22 exceptions, in five groups:

- [ ] **"no `Hours:` line with numbers"**. `NOTES.md` line 4 says "Hours: to do".
- [ ] **"this step ends a milestone and needs its defence"** and **"the capstone needs a defence and a demo video"**. `NOTES.md` lines 5 and 6 say "to do". The defence is pass or fail.
- [ ] **"the reflection line … is missing or empty"**, three times. The three lines at the end of `NOTES.md` have no text yet.
- [ ] **"no `Practice:` line"**. It isn't graded, but step 22 reads it.
- [ ] **"Secrets: looks like …"**, 12 times. Seven are in `.dev.vars`, `.dev.vars.staging` and `.dev.vars.production`. Git ignores these files, and `git log --all` finds no commit of them. The other five look like invented values: `postgresql://missing:missing@127.0.0.1:9/missing` (`vitest.config.ts`, line 38) and the test strings in `test/db-url.test.ts`, such as `postgresql://neondb_owner:s3cret-Pa55word@ep-test-123…` (line 6).
- [ ] **"a schema has an ID field that may let the caller choose the company or user"**. Likely a false alarm: in `src/tools/whoami.ts` those fields are in the `outputSchema`, and the input is `inputSchema: z.strictObject({})`.
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata`"**. Likely a false alarm: Cloudflare blocks the checker's Python client with "error code: 1010" before the server sees it. The same call with `curl` gets `HTTP/2 401` and `www-authenticate: Bearer resource_metadata="https://learn-mcp-step-21.mmrhaq.workers.dev/.well-known/oauth-protected-resource/mcp"`, without a token and with a made-up one.

## 2. Claude's review: leads to check yourself

The submission checklist, in the README's order:

- [ ] **Fork synced.** Evidence missing: the bootcamp has 9 newer commits. They merge without conflicts, and don't change this step's checklist.
- [ ] **Code in the step folder, and pushed.** Can't tell yet: the last commit is there, and new changes are waiting.
- [ ] **No secrets committed.** See part 1.
- [ ] **Deployed, and `/mcp` works.** Evidence found: the `curl` answers above. Nobody has signed in on production yet.
- [ ] **Tenant isolation.** Evidence found: `it("a run for another company's order number finds nothing and stops"` (`test/reminders.test.ts`, line 204), `it("refuses a requestState replayed by a manager of another company"` (`test/confirm.test.ts`, line 163), and oracle cases O13 and O14. The company is set in one place: `SELECT set_config('app.tenant_id', $1, true)` (`src/db/tenant.ts`, line 64).
- [ ] **Works in claude.ai.** Evidence found: `claude.png`, `claude-2.png`, `claude-3.png`.
- [ ] **Works in ChatGPT.** Evidence found: `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`.
- [ ] **Core rows and two extras, justified.** Evidence found: "How each Core row is met" and "The extras I chose" in `NOTES.md`, each extra with its need, cost and fallback.
- [ ] **Architecture, evaluation, setup, demo script and price.** Evidence found: a section for each in `NOTES.md`.
- [ ] **`VERIFICATION.md` for the tagged commit.** Evidence missing: "**Commit:** to do" (line 5), and levels 1 and 2 say "to do, on the commit". Levels 3 and 4 have results.
- [ ] **`CLIENT.md`.** Evidence found: discovery notes, proposal and price. Evidence missing: demo feedback ("Trial with him | to do", line 8) and test results (five times "not run").
- [ ] **Defence, demo video, required reading, Reflection.** Evidence missing.
- [ ] **Screenshots show three different screens in each app.** Evidence found: ChatGPT shows the stock table, reorder form and order card. Claude shows the stock table, dashboard and order card.

Other leads:

- [ ] **Unfinished markers.** `NOTES.md` line 312: "What I changed or refused in the proposals, and why: to do." The defence also asks for one change you made. Line 276: "Its yearly price: to do".
- [ ] **Two misses in the app runs.** `NOTES.md`: "✗ no dashboard call in the log" (ChatGPT, `dash-1`). Claude, for `reorder-1`: "opened the dashboard and two order cards, not the form". Check: can you explain them if asked?
- [ ] **Does the Workflow earn its place while email is off?** `NOTES.md`: "With email off, it only shows that the waiting, the timing and the recording work." The interview supports the need. Check: be ready to defend it.

## 3. Not checked

The tools behind sign-in on production, what the videos will show, and a fresh clone with an empty database.

## 4. Your decisions

- [ ] When to hold the client's trial, and with whom.
- [ ] The price of $49 a month and $99 for set-up.
- [ ] What you changed or refused in Claude's proposals.
