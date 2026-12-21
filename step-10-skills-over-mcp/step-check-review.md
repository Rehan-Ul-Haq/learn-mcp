# Check of step-10-skills-over-mcp before commit

Checked on 2026-12-21 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** twice. First with `--run --live` (typecheck, the full tests and the live URL), then again with `--live` only, after `NOTES.md`, the screenshots and the client results were added. `step-check.md` is the second run.

## 1. What the code found

22 exceptions in the second run. For each one, in the code's own words, then the likely cause:

- [ ] **"no `Practice:` line: step 22's scorer reads it (not graded)"**. `NOTES.md` still reads "Practice: [FILL: your 15 answers, before opening the key]". Answer the 15 questions without AI and write them as `Practice: 1 B, 2 D, …`.
- [ ] **"no YouTube, Loom, Google Drive or Vimeo link: this step ends a milestone and needs its defence"**. Line 4 still reads "Defence video: [FILL: link to defence 3, opens without signing in]". Step 10 ends milestone 3, so defence 3 is required.
- [ ] **"no package-lock.json committed: pin versions"**. Nothing in step 10 is committed yet; `package-lock.json` is in the folder and goes in with the first commit.
- [ ] **"looks like a Postgres connection string with a password"** and **"looks like a secret assigned in code or config"** (14 lines). False alarms for committing. The real ones are in `.dev.vars` and `.dev.vars.production`, which `git check-ignore` shows are ignored (`.gitignore` lines 12 and 13). The rest are placeholders: `.dev.vars.example` lines 53 and 54, `vitest.config.ts` line 25 ("postgresql://missing:missing@127.0.0.1:9/missing") and the made-up strings in `test/db-url.test.ts`.
- [ ] **"cloudflare.config.ts still sets nodejs_compat"**. A false alarm: the only match is the comment on line 24, "// default from 2026-08-04, so no nodejs_compat flag is needed."
- [ ] **"a schema has an ID field that may let the caller choose the company or user"**. False alarms, as the code itself says "(fine only if it isn't a tool's input)". `src/tools/whoami.ts` line 21 is `whoami`'s output schema, and `src/auth/sso-setup.ts` line 182 is the admin's SSO setup page, not an MCP tool. `update_company_playbook` takes only `monthly_target`, `product_terms` and `signoff_steps`, and `test/tenant-context.test.ts` checks that no tool's input has a company or user ID.
- [ ] **"3 files import the driver"**. Carried over from step 8: `src/sales/create-order.ts` has a type-only import, and `src/db/client.ts` and `src/db/tenant.ts` are the tenant/data module. The new skill and playbook code reads Neon only through `forTenant`. The architecture rules and their check arrive in step 17.
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata` … in the WWW-Authenticate header"**. Not the Worker: Cloudflare refuses Python's default User-Agent with "error code: 1010" before the Worker runs. With curl, the same URL answered `HTTP/2 401` and `www-authenticate: Bearer resource_metadata="https://learn-mcp-step-10.sr-rehan.workers.dev/.well-known/oauth-protected-resource/mcp"`. Step 9's report had the same line.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced with the bootcamp repo.** Can't tell from the files: check GitHub Desktop or the fork's page.
- [ ] **All code in `step-10-skills-over-mcp/` and pushed.** Evidence missing: `git status` lists the whole folder as new ("?? step-10-skills-over-mcp/src/" and the rest). Commit and push it.
- [ ] **No secrets committed.** Evidence found: `.dev.vars` and `.dev.vars.production` are git-ignored, and `hyperdrive.json` was deleted after both Hyperdrive configs were created.
- [ ] **Deployed, and the `/mcp` URL works.** Evidence found: `NOTES.md` line 1; "The live server refuses a call without sign-in: yes" and "It refuses a made-up token: yes"; both clients used the server.
- [ ] **Tenant isolation: the shared skill holds no company data, each playbook only to its company, never cached as public.** Evidence found: `tests/tenancy/cross-tenant.test.ts` checks each company's playbook through `skills/list`, `skills/get` and `resources/read` both ways; `test/skills.test.ts` checks `cacheScope` is "private"; the first checker run reports "Tests  471 passed (471)". In the clients, Sara saw Rs 500,000 and Omar Rs 300,000.
- [ ] **Works in claude.ai or Claude Desktop.** Evidence found: `NOTES.md`, "Loaded skill monthly-sales-review" and the playbook re-check, with `claude.png`.
- [ ] **Works in ChatGPT.** Evidence found: the playbook saved and quoted for Omar's company only, with `chatgpt.png`; `NOTES.md` records that ChatGPT showed no skill as loaded and the matrix's "Partial", as the checklist allows.
- [ ] **Project defence recorded and linked.** Evidence missing (part 1).
- [ ] **Screenshots `claude.png` and `chatgpt.png`.** Evidence found: both are in the folder. They are about 460 pixels wide; replace them with the full-size originals if you have them, so the tool calls are readable.
- [ ] **NOTES.md starts with the live `/mcp` URL.** Evidence found: "The URL is this step's Worker: yes".
- [ ] **Reflection: three lines in your own words.** Evidence found: all three lines are there.
- [ ] **Tagged `step-10-done` and pushed.** Evidence missing: "not tagged yet".
- [ ] **Submitted through the form.** Can't tell from the files.

Other leads:

- [ ] **Step 9's dev `.dev.vars` still has a placeholder and a broken owner string.** Not part of step 10's grade, but step 9's scripts and tests won't run until its two `step-09-dev` owner strings are pasted back.
- [ ] **Sara's company has no policy documents yet.** The review can't cite a policy for her, and says so. Copy `.dev.vars.ai` into step 10 if you want her policies embedded.

## 3. Not checked

- Anything behind sign-in beyond the prompts in `NOTES.md`: for example a member (not an admin) trying `update_company_playbook` in a real client. The tests cover it ("a member is refused with nothing stored").

## 4. Your decisions

- [ ] **Cloudflare's error 1010 for Python's User-Agent.** Claude and ChatGPT aren't affected, but a grader's Python script would see 403. Either look at your Cloudflare account's bot settings yourself, or keep the note in `NOTES.md` (Tests table) on how to check the URL.
