# Checker report: step check of step-21-capstone-mcp-app

Made by the work-checker skill (scripts/check.py). No AI: the same files always give the same report. Saved unedited; to change it, run the check again.

**Read:** `step-21-capstone-mcp-app/README.md` (its Submission checklist); the files in `step-21-capstone-mcp-app`; git (tracked files, tags, changes); `npm run typecheck`, `npm test` and the architecture check; the live /mcp URL, called without signing in

## Exceptions to look into (22)

- [ ] NOTES.md: no `Hours:` line with numbers (layout in docs/notes-template.md)
- [ ] NOTES.md: no `Practice:` line: step 22's scorer reads it (not graded)
- [ ] NOTES.md: no YouTube, Loom, Google Drive or Vimeo link: this step ends a milestone and needs its defence
- [ ] NOTES.md: the capstone needs a defence and a demo video
- [ ] NOTES.md: the reflection line on what you learned is missing or empty
- [ ] NOTES.md: the reflection line on what was hard and how you got past it is missing or empty
- [ ] NOTES.md: the reflection line on what you will learn next on your own is missing or empty
- [ ] Secrets: looks like an Anthropic API key: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a secret assigned in code or config: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a secret assigned in code or config: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] The bootcamp's stack and tenancy rules (AGENTS.md): a schema has an ID field that may let the caller choose the company or user: `step-21-capstone-mcp-app/src/tools/whoami.ts` line 25 (`companyId`); `step-21-capstone-mcp-app/src/tools/whoami.ts` line 25 (`userId`) (fine only if it isn't a tool's input)
- [ ] The live server (--live): it answered HTTP 403, not 401: clients only start sign-in on a 401
- [ ] The live server (--live): no `resource_metadata="…"` in the WWW-Authenticate header, so Claude and ChatGPT can't find where to sign in

## What the code checked

**Files the step asks for**

| Check | Result |
| --- | --- |
| `package.json` | yes |
| `cloudflare.config.ts` | yes |
| `tsconfig.json` | yes |
| `NOTES.md` | yes |
| `claude.png` | yes |
| `chatgpt.png` | yes |
| `.dev.vars.example` | yes |
| `VERIFICATION.md` | yes |
| `CLIENT.md` | yes |

**NOTES.md**

| Check | Result |
| --- | --- |
| NOTES.md starts with the live /mcp URL | yes |
| The URL is this step's Worker | yes |
| A Route line (one route kept) | yes |
| An Hours line with your hours | **no**: no `Hours:` line with numbers (layout in docs/notes-template.md) |
| Practice answers line (`Practice: 1 B, 2 D, …`) | **no**: no `Practice:` line: step 22's scorer reads it (not graded) |
| A defence video link | **no**: no YouTube, Loom, Google Drive or Vimeo link: this step ends a milestone and needs its defence |
| Two video links (defence and demo) | **no**: the capstone needs a defence and a demo video |
| Reflection: what you learned | **no**: the reflection line on what you learned is missing or empty |
| Reflection: what was hard and how you got past it | **no**: the reflection line on what was hard and how you got past it is missing or empty |
| Reflection: what you will learn next on your own | **no**: the reflection line on what you will learn next on your own is missing or empty |

**Git**

| Check | Result |
| --- | --- |
| `.dev.vars` (local secrets) is not committed | yes |
| `.env` is not committed | yes |
| `node_modules/` is not committed | yes |
| `.wrangler/` is not committed | yes |
| `.cloudflare/` is not committed | yes |
| `dist/` (build output) is not committed | yes |
| A lockfile is committed | yes |
| Tag step-21-done | not checked: not tagged yet: tag the commit in GitHub Desktop once the step is finished |
| Everything is committed | not checked: 2 changed or new file(s) not committed yet (review them in GitHub Desktop) |

**Secrets**

| Check | Result |
| --- | --- |
| `step-21-capstone-mcp-app/.dev.vars` line 54 | **no**: looks like an Anthropic API key: if it is real and was ever committed, rotate it, then remove it |
| `step-21-capstone-mcp-app/.dev.vars` line 31 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-21-capstone-mcp-app/.dev.vars` line 40 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-21-capstone-mcp-app/.dev.vars` line 12 | **no**: looks like a secret assigned in code or config: if it is real and was ever committed, rotate it, then remove it |
| `step-21-capstone-mcp-app/.dev.vars` line 54 | **no**: looks like a secret assigned in code or config: if it is real and was ever committed, rotate it, then remove it |
| `step-21-capstone-mcp-app/.dev.vars.production` line 1 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-21-capstone-mcp-app/.dev.vars.staging` line 1 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-21-capstone-mcp-app/vitest.config.ts` line 38 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-21-capstone-mcp-app/test/db-url.test.ts` line 6 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-21-capstone-mcp-app/test/db-url.test.ts` line 31 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-21-capstone-mcp-app/test/db-url.test.ts` line 32 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-21-capstone-mcp-app/test/db-url.test.ts` line 33 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |

**The bootcamp's stack and tenancy rules (AGENTS.md)**

| Check | Result |
| --- | --- |
| No wrangler config: the step is configured in cloudflare.config.ts | yes |
| No wrangler dependency | yes |
| compatibilityDate is set in cloudflare.config.ts | yes |
| No nodejs_compat flag (on by default from 2026-08-04) | yes |
| Worker name (the capstone may use its own) | yes |
| No earlier step's name left in the config | yes |
| MCP SDK v2 (@modelcontextprotocol/server), not v1 | yes |
| No deprecated McpAgent class | yes |
| The server uses createMcpHandler | yes |
| Zod 4 is a dependency | yes |
| Input schemas are wrapped in z.object(...) | yes |
| package.json has a `dev` script | yes |
| package.json has a `deploy` script | yes |
| package.json has a `typecheck` script | yes |
| package.json has a `test` script | yes |
| package.json has a `build:widgets` script | yes |
| The deploy script uses cf, not wrangler | yes |
| No data kept in the Worker's memory between requests | yes |
| No tool input takes a company or user ID | **no**: a schema has an ID field that may let the caller choose the company or user: `step-21-capstone-mcp-app/src/tools/whoami.ts` line 25 (`companyId`); `step-21-capstone-mcp-app/src/tools/whoami.ts` line 25 (`userId`) (fine only if it isn't a tool's input) |
| Migrations force row-level security | yes |
| No role is given BYPASSRLS | yes |
| The company is set per transaction with set_config | yes |
| Only a small tenant/data module imports the database driver | yes |
| A cross-tenant test suite is in the step | yes |
| ARCHITECTURE.md is in the step | yes |
| scripts/check-architecture.sh is in the step | yes |

**Typecheck, tests and architecture (--run)**

| Check | Result |
| --- | --- |
| `npm run typecheck` passes | yes |
| `npm test` passes | yes |
| `test` summary | yes: Test Files  41 passed (41) / Tests  580 passed (580) / Duration  249.96s (tests 92%, transform 5%, setup 2%) |
| The architecture check passes | yes |

**The live server (--live)**

| Check | Result |
| --- | --- |
| The live server refuses a call without sign-in | yes |
| It answers 401 without a token | **no**: it answered HTTP 403, not 401: clients only start sign-in on a 401 |
| The 401 names its resource metadata (WWW-Authenticate) | **no**: no `resource_metadata="…"` in the WWW-Authenticate header, so Claude and ChatGPT can't find where to sign in |
| It refuses a made-up token | yes |
| Tools behind sign-in | not checked: the checker never signs in, so test them yourself in Claude and ChatGPT (your screenshots) |


Seal (lets `stepcheck` confirm this report is unedited): 126c05dfc9847266
