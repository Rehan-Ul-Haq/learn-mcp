# Check of step-19-generative-ui-dashboard before commit

Checked on 2026-12-26 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** a Claude Code session on your local clone, with `--run` and `--live`, on commit `318725c` plus changes to `NOTES.md`. After it, only `NOTES.md` and three screenshots changed.

## 1. What the code found

The tests pass: "Test Files  60 passed (60) / Tests  1011 passed (1011)" (`step-check.md`). So do the typecheck and the architecture check.

24 exceptions. For each one, in the code's own words, then the likely cause:

- [ ] **"no `Hours:` line with numbers"**. It reads "Hours: total ___" (`NOTES.md`, line 3).
- [ ] **"no `Practice:` line: step 22's scorer reads it (not graded)"**. It reads "Practice: not done yet" (`NOTES.md`, under `## Practice`).
- [ ] **3 × "the reflection line on … is missing or empty"**. The three lines at the end of `NOTES.md` have labels and nothing after them. They are yours to write.
- [ ] **16 × "Secrets: looks like…"**. Likely false alarms, by where they are:
  - `.dev.vars` (7 hits) and `.dev.vars.production` (2) hold your real values. The code confirms "`.dev.vars` (local secrets) is not committed: yes", and `npm run check:secrets` found "No secret in the 292 files git tracks or would add."
  - `.dev.vars.example` lines 60 and 61, `vitest.config.ts` line 39 and `test/db-url.test.ts` lines 6 and 31 to 33 look like placeholders and made-up test values, as in steps 17 and 18. Look at them once.
- [ ] **"a schema has an ID field that may let the caller choose the company or user"**. Likely a false alarm, as in steps 17 and 18. `whoami`'s fields are its answer; its input is "inputSchema: z.strictObject({})" (`src/tools/whoami.ts`, line 24). `src/auth/sso-setup.ts` line 182 is a web page's form, not a tool.
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata="…"` in the WWW-Authenticate header"**. Likely a false alarm, as in steps 13 to 18: Cloudflare seems to refuse the checker's Python client before your Worker runs. The same call with curl, right after, gave 401 and named the resource metadata.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Evidence missing: 2 commits behind `upstream/main` (`8b8be81`, `b6e165b`). They change `README.md`, `RANKING.md`, `AGENTS.md` and an image, not this step.
- [ ] **All code in the step folder and pushed.** Not yet: the branch is 2 commits ahead of your fork, and `NOTES.md`, the new screenshots and these two reports aren't committed.
- [ ] **No secrets committed.** Evidence found: see part 1.
- [ ] **Deployed, and the `/mcp` URL works.** Evidence found: version "`99a41b9c`" (`NOTES.md`, Tests), and it answered 401 to curl today.
- [ ] **Tenant isolation: every intent and widget is scoped to the caller's company.** Evidence found: "Step 19: every part of the dashboard, over every date there is." (`tests/tenancy/cross-tenant.test.ts`, line 155), and "every tool shows its own data and none of %s's" (`test/data-matrix.test.ts`, line 404) for both demo companies. In the real apps, d20 passed in both ([results](evals/results-apps.md)).
- [ ] **Works in claude.ai or Claude Desktop.** Evidence found: "Claude: 19 of 20 passed" (`evals/results-apps.md`). Claude Desktop wasn't tried.
- [ ] **Works in ChatGPT.** Evidence found: "ChatGPT: 20 of 20 passed" (`evals/results-apps.md`).
- [ ] **Two different intents, two different dashboards, in Claude and ChatGPT.** Evidence found: `claude.png` (last quarter) and `claude-2.png` with `claude-3.png` (top and quiet customers); `chatgpt.png` (top and quiet customers) and `chatgpt-2.png` (sales by city). No email or other chats are visible.
- [ ] **`NOTES.md` starts with the live URL.** Evidence found: line 1.
- [ ] **Reflection.** Evidence missing: see part 1.
- [ ] **Tag `step-19-done`, and the form.** Not yet, on purpose: the tag goes on the finished commit.

Then the other leads:

- [ ] **The company comes only from the token.** "const orgId = claims[ORG_CLAIM];", and membership is read again on every request: "const membership = await loadMembership(db, orgId, userId);" (`src/tenant/context.ts`, lines 49 and 55).
- [ ] **The new tool's input is tight and read-only.** "inputSchema: z.strictObject({" and "readOnlyHint: true" (`src/tools/show-dashboard.ts`, lines 58 and 77). Its description is long, because it also says when to use the other tools.
- [ ] **Placeholders in the config.** "authDb: \"REPLACE_WITH_STAGING_D1_ID\"" and three more (`cloudflare.config.ts`, lines 68 to 71). Only the staging part has them, and `NOTES.md` says why. The production IDs are real. Check that you're happy to explain it.
- [ ] **One prompt still fails in Claude.** "d02 still fails, and I don't know a fix from my side" (`NOTES.md`). It is written down openly.
- [ ] **In your own words.** I can't tell from the files. Read "What I built and how to run it" and the generative UI section once, and change what you wouldn't say yourself.

## 3. Not checked

- The tools behind sign-in, by the code: it never signs in.
- Claude Desktop.
- The oracle (`npm run oracle`): it wasn't run against step 19's server.
- `npm test` against a new, empty Neon branch: the tests ran on your step-19-dev branches.

## 4. Your decisions

- [ ] Whether an empty staging setup in this step is fine for you, or you want it removed (`NOTES.md`, My decisions).
- [ ] Your hours, the practice answers and the three reflection lines (`NOTES.md`).
