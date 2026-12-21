# Check of step-08-semantic-search-pgvector before commit

Checked on 2026-12-21 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** the Code tab, in the fork, with `--run --live` (typecheck, tests, git and the live server). The code's self-test passed 38 of 38 first.

## 1. What the code found

21 exceptions. For each one, in the code's own words, then the likely cause:

- [ ] **"NOTES.md: no `Practice:` line: step 22's scorer reads it (not graded)"**. Likely because the practice questions haven't been taken yet: line 217 says "Practice: not taken yet". Check: answer the fifteen questions with the practice-questions skill, then replace that line (`NOTES.md`, line 217).
- [ ] **"NOTES.md: no YouTube, Loom, Google Drive or Vimeo link: this step ends a milestone and needs its defence"**. Likely because the defence isn't recorded: "Defence video: not recorded yet" (`NOTES.md`, line 4). This is the step's pass-or-fail gate.
- [ ] **"cloudflare.config.ts still sets nodejs_compat"**. Likely a false alarm: the only match is a comment, "// default from 2026-08-04, so no nodejs_compat flag is needed." (`cloudflare.config.ts`, line 24), and no `compatibilityFlags` is set. This rule reads the config without removing comments, so a grader running the same check sees the same line. Check: whether to reword the comment.
- [ ] **"a schema has an ID field that may let the caller choose the company or user: `src/auth/sso-setup.ts` line 182 (`companyId`); … `src/tools/whoami.ts` line 21 (`companyId`), (`userId`)"**. Likely two different things:
  - `whoami.ts` line 21 is the **output** schema; its input is "inputSchema: z.strictObject({})" (`src/tools/whoami.ts`, line 20). Looks like a false alarm.
  - `sso-setup.ts` line 182, "const companyOnly = z.object({ companyId: z.string().min(1).max(64) });", is the admin page's form body, not an MCP tool. The handler refuses anyone who isn't an admin of that company: "if (!companies.some((c) => c.id === companyId)) return fail(403, "Only an admin of this company can set up its single sign-on.");" (`src/auth/sso-setup.ts`, line 227). A test proves a plain member is refused ("refuses a plain member of the company", `test/sso.test.ts`, line 167); no test tries an admin of another company.
- [ ] **"3 files import the driver: `src/sales/create-order.ts`, `src/db/client.ts`, `src/db/tenant.ts`"**. Likely a false alarm: two are type-only imports, "import type { Client } from "pg";" (`src/sales/create-order.ts`, line 14; `src/db/tenant.ts`, line 30); only `src/db/client.ts` line 26 imports the driver itself. Step 07 has the same three.
- [ ] **"it answered HTTP 403, not 401: clients only start sign-in on a 401"** and **"no `resource_metadata="…"` in the WWW-Authenticate header"**. Likely not the server: the 403 body is Cloudflare's "error code: 1010" (a browser-signature block), which Cloudflare's network sends before the request reaches the Worker, because the checker uses Python's default user agent. The same request with a `curl/8.7.1` user agent got "401" with "WWW-Authenticate: Bearer resource_metadata=…", and step 07 behaves identically. Check: whether a grader's script would hit the same block (part 4).
- [ ] **14 × "looks like a Postgres connection string with a password" / "a secret assigned in code or config"**. Likely all fine, by where they are:
  - `.dev.vars` lines 9, 23, 30, 35, 36 and `.dev.vars.production` lines 1 and 2: the real local secrets. Git-ignored, and `git log --all` shows they were never committed (nor `.dev.vars.ai`, `hyperdrive.json`, `.dev.vars.deploy`).
  - `.dev.vars.example` lines 53 and 54: placeholders, "OWNER_PASSWORD@ep-zzzz-zzzz.REGION…" and "WRITTEN_BY_THE_SCRIPT".
  - `vitest.config.ts` line 25, "postgresql://missing:missing@127.0.0.1:9/missing", and `test/db-url.test.ts` lines 6, 31 to 33: test fakes on made-up hosts.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Can't tell from the files: `git fetch upstream` showed 0 commits behind on 2026-12-21.
- [ ] **All code in the step folder, pushed.** Evidence found: the code report says "Tag step-08-done | yes", and "2 changed or new file(s) not committed yet" (`NOTES.md` and this check's reports).
- [ ] **No secrets committed.** Evidence found: part 1, the 14 secret lines; no real secret file in git history.
- [ ] **Deployed, and the `/mcp` URL works.** Evidence found, with a caveat: 401 with `resource_metadata` for a normal client; 403 (Cloudflare 1010) for Python's default user agent. "Live server: https://learn-mcp-step-08.sr-rehan.workers.dev/mcp" (`NOTES.md`, line 1).
- [ ] **`evals/retrieval.json` runs in CI; NOTES records found-in-the-top-three, abstentions and the threshold.** Evidence found: "run: node scripts/eval-retrieval.ts" (`../.github/workflows/step-08-retrieval.yml`, line 40); "| CI, "step-08 retrieval" on GitHub | passed (run 50758956478) |" (`NOTES.md`, line 63); "### The threshold I chose: 0.52 for bge-m3" with the table below it (`NOTES.md`, lines 89 to 91).
- [ ] **Tenant isolation: forced RLS on passages and embeddings, and a test that one company never gets another's passage.** Evidence found: "ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;" (`db/migrations/0009_search_by_meaning.sql`, line 171); "it("never returns another company's passage, even asked in that passage's own words"" (`test/search-tools.test.ts`, line 182); "it("never finds another company's identical passage, even with no company in the search"" (`test/policy-passages.test.ts`, line 54); the cross-tenant suite attacks all three new tools (`tests/tenancy/cross-tenant.test.ts`, lines 125 to 131).
- [ ] **Works in claude.ai or Claude Desktop.** Can't tell from the files: `claude.png` shows a cited rule ("(Discounts, line 6)"), an abstention on annual leave, and a product search, with the tool calls named.
- [ ] **Works in ChatGPT.** Can't tell from the files: `chatgpt.png` shows a cited rule ("(Discounts, line 6)"), an abstention on Sunday delivery, and a product search. ChatGPT shows "Worked for …" with a label, not the tool's name; NOTES records this (line 196).
- [ ] **Project defence recorded, link in NOTES.** Evidence missing: "Defence video: not recorded yet" (`NOTES.md`, line 4).
- [ ] **Screenshots committed as `claude.png` and `chatgpt.png`, a cited answer and an abstention in each.** Evidence found: both files are in the folder and committed; their content, above.
- [ ] **NOTES.md starts with the live `/mcp` URL.** Evidence found: line 1 (the code report says "yes").
- [ ] **Reflection: three lines in your own words.** Evidence found that the three lines exist (code report: "yes" for each). Can't tell from the files whether they are your words; see the next lead.
- [ ] **Tagged `step-08-done` and pushed.** Evidence found: the code report, "Tag step-08-done | yes"; it sits on `0e287c8`.
- [ ] **Submitted through the form.** Can't tell from the files.

Then any other lead:

- [ ] **NOTES reads as written by Claude.** The Reflection, "In my words" and most sections were drafted by Claude in this thread, for example "- **What I learned:** search by meaning has two parts. A model turns a sentence into numbers (bge-m3 on Workers AI)…" (`NOTES.md`, line 221). Check: the checklist asks for your own words; `docs/notes-template.md` says "the answers are yours".
- [ ] **The Hours split is a suggestion.** "Hours: in class 4 · at home 1 · total 5" (`NOTES.md`, line 3): the total is yours, the split was Claude's guess. Check it.
- [ ] **A cross-company test for the SSO page.** Only a plain member of the same company is tested (`test/sso.test.ts`, line 167). Line 227 of `src/auth/sso-setup.ts` also refuses an admin of another company, but no test proves it. Check: whether to add one (this code is from step 4).

## 3. Not checked

- What the screenshots show was read by Claude from the images, not by code.
- The tools behind sign-in on the live server: the checker never signs in; the screenshots cover them.
- The deployed secret's value, the defence video, and the form.

## 4. Your decisions

- [ ] Whether to reword the comment in `cloudflare.config.ts` line 24, so the checker (and a grader's copy of it) stops flagging `nodejs_compat`.
- [ ] Whether to raise the Cloudflare 1010 block with the bootcamp, in an issue on panaversity/learn-mcp: the checker's live test reports 403 for any learner's server whose account blocks Python's default user agent.
- [ ] The Hours split, the Reflection and the "In my words" text: yours to rewrite, in `NOTES.md`.
- [ ] Whether to add the SSO cross-company test, in step 08's thread.
