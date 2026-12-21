# Check of step-09-generative-ui-mcp-apps before commit

Checked on 2026-12-21 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** the Code tab, with `--live` but without `--run`, because a test run against the same `step-09-dev` branches was already going. The tests were run separately (part 3).

## 1. What the code found

22 exceptions. For each one, in the code's own words, then the likely cause:

- [ ] **"`claude.png` is missing"** and **"`chatgpt.png` is missing"**. Likely because the client tests (prompt 7) aren't done yet. Save a screenshot of a widget rendering in each client in the step folder.
- [ ] **"no `Practice:` line: step 22's scorer reads it (not graded)"**. Likely because line 189 of `NOTES.md` still reads "Practice: [FILL: your 15 answers, before opening the key]". Answer the 15 questions without AI and write them as `Practice: 1 B, 2 D, …`.
- [ ] **"looks like a Postgres connection string with a password"** (14 lines) and **"looks like a secret assigned in code or config"** (1 line). Likely false alarms for committing. 9 are in `.dev.vars` and `.dev.vars.production`, which are git-ignored, and the code's own git check says "`.dev.vars` (local secrets) is not committed: yes". The rest are placeholders: `.dev.vars.example` lines 53 and 54 ("OWNER_PASSWORD", "WRITTEN_BY_THE_SCRIPT"), `vitest.config.ts` line 25 ("postgresql://missing:missing@127.0.0.1:9/missing"), and the made-up strings in `test/db-url.test.ts`. Check: none of these files is in `git ls-files`.
- [ ] **"cloudflare.config.ts still sets nodejs_compat"**. Likely a false alarm: the only match is a comment, line 24: "// default from 2026-08-04, so no nodejs_compat flag is needed." Nothing in the config sets a compatibility flag.
- [ ] **"a schema has an ID field that may let the caller choose the company or user"**. Likely false alarms, as the code itself says "(fine only if it isn't a tool's input)". `src/tools/whoami.ts` line 21 is inside `outputSchema` ("outputSchema: z.object({ userId: z.string(), … companyId: z.string()"), what whoami returns. `src/auth/sso-setup.ts` line 182 ("const companyOnly = z.object({ companyId: … })") is the body of the admin's SSO setup page, not an MCP tool. Both came from earlier steps. `test/tenant-context.test.ts` ("isn't offered by any tool's input schema, at any depth") checks every tool, `open_order_form` included.
- [ ] **"3 files import the driver"**. `src/sales/create-order.ts` line 14 is a type-only import ("import type { Client } from \"pg\";"), so it brings in no driver code. `src/db/client.ts` and `src/db/tenant.ts` are the tenant/data module. Carried over from step 8; the architecture rules and their check arrive in step 17.
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata` … in the WWW-Authenticate header"**. Likely not the Worker: the checker calls with Python's default User-Agent, and Cloudflare refuses that at its edge with "error code: 1010" before the Worker runs. The same request with another User-Agent answered 401 with "missing authorization header" and `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-09.sr-rehan.workers.dev/.well-known/oauth-protected-resource/mcp"`. Step 8's URL gives the same 403 to Python, so this is an account setting, not step 9's code. See part 4.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Can't tell from the files: check GitHub Desktop or the fork's page on github.com.
- [ ] **All code in `step-09-generative-ui-mcp-apps/` and pushed.** Evidence found that it is committed: `git status` shows only `NOTES.md` changed. Evidence missing that it is pushed: `git log origin/main..HEAD` lists 2 commits not on GitHub yet ("step-09 worker deploy", "step-09 base code from step-08").
- [ ] **No secrets committed (`.dev.vars.example` only).** Evidence found: the code's git checks for `.dev.vars` and `.env` say "yes". The secret hits in part 1 are in git-ignored files or placeholders.
- [ ] **Deployed, and the `/mcp` URL works.** Evidence found: `NOTES.md` line 1, "Live server: https://learn-mcp-step-09.sr-rehan.workers.dev/mcp"; the live check says "The live server refuses a call without sign-in: yes" and "It refuses a made-up token: yes". The 401 half fails only for Python's User-Agent (part 1).
- [ ] **Tenant isolation: widgets show only the signed-in company's data, and every tool a widget calls re-checks the company.** Evidence found: `tests/tenancy/cross-tenant.test.ts` attacks `open_order_form` ("open_order_form: [{}, { customer: target.customer, items: [{ product: target.product, quantity: 1 }] }]") and the three resources ("expect(mine.pages).toBe(theirs.pages)"). `test/widgets.test.ts` checks the pages are the same for every company ("are the same page for every company: no data is in them"). The widgets reach the server only through `app.callServerTool` (`widgets/shared/useWidget.ts`, `callTool`), which comes back in through `mcpWithAuth` in `src/index.ts`. Results: 447 of 447 on the first full run against `step-09-dev`; a second run had 2 failures, both "The sales database didn't answer", which are being rerun (part 3).
- [ ] **Works in claude.ai or Claude Desktop.** Can't tell from the files: the client checklist in `NOTES.md` is still empty ("| R1 | The orders table appears with the result | … | [FILL] |").
- [ ] **Works in ChatGPT.** Can't tell from the files, as above.
- [ ] **Screenshots `claude.png` and `chatgpt.png` showing a React widget.** Evidence missing (part 1).
- [ ] **NOTES.md starts with the live `/mcp` URL.** Evidence found: line 1, and the code says "The URL is this step's Worker: yes".
- [ ] **Reflection: three lines in your own words.** Evidence found: "- What I learned: how the four steps work…", "- What was hard, and how I got past it: this flow was actually hard for me to learn…", "- What I will learn next on my own: Skills over MCP."
- [ ] **Tagged `step-09-done` and pushed.** Evidence missing: "not tagged yet".
- [ ] **Submitted through the form.** Can't tell from the files.

Other leads:

- [ ] **NOTES.md still has 42 `[FILL]` markers.** Most are the empty client-test cells. Six are prose only you can write: line 9 ("[FILL: two or three sentences in your own words: what the step added…]"), line 50 (the "Why" column of My decisions), line 91 (what the preview host caught), line 101 (tenant isolation), line 185 (differences between Claude and ChatGPT) and line 189 (Practice). Your grading notes ask for "No `[FILL]`, `TODO`, empty "What I saw" cells" before tagging.
- [ ] **Much of NOTES.md reads as Claude-written.** The "My decisions" table, "Three mistakes I designed against", "What the preview host caught" and the setup log were drafted by Claude as factual records. Quote: "| Save button | **Save** is a plain button with a click handler, not a form submit | The preview host caught it: …". The step asks for your own words, and your grading notes say NOTES that read like a Claude build log cost points. Check: rewrite the "Why" column and the short summaries in your voice; the tables of facts can stay.
- [ ] **The second full test run had 2 failures.** `test/orders-tools.test.ts` ("splits a page between two orders on the same day without losing either": "Cannot read properties of undefined (reading 'orders')") and the cross-tenant suite ("DatabaseError: The sales database didn't answer"). Both point to a dropped Neon connection, and the same suite passed 447 of 447 an hour before. Your grading notes say "Flaky usually means a bug", so record the rerun's result in NOTES' test table either way.

## 3. Not checked

- The typecheck and tests through `--run`: run separately instead. `npm run typecheck` passed. `npm test`: 447/447 on the first run; 445/447 on the second (part 2); the two failing files are being rerun.
- Anything behind sign-in on the live server: the widgets rendering, the theme, the callbacks (Next page, regroup, Save) and the error states in Claude and ChatGPT. That is the client checklist in `NOTES.md`.
- The defence video: not needed at step 9 (milestones are steps 4, 8, 10, 15, 18 and 21).

## 4. Your decisions

- [ ] **Cloudflare's error 1010 for Python's User-Agent.** Claude and ChatGPT aren't affected (step 8 worked in both), but a grader's script that calls your URL with Python would see a 403 instead of the 401. Decide whether to look at your Cloudflare account's bot settings (Security → Bots, for example Bot Fight Mode) in the dashboard yourself, or to note it in NOTES.md with how to check the URL (curl, or any MCP client). It affects step 8's URL too.
- [ ] **How much of the Claude-drafted NOTES to keep.** The facts and test results are evidence. The explanations should be yours.
