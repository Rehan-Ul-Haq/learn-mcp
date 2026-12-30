# Checker report: step check of step-10-skills-over-mcp

Made by the work-checker skill (scripts/check.py). No AI: the same files always give the same report. Saved unedited; to change it, run the check again.

**Read:** `step-10-skills-over-mcp/README.md` (its Submission checklist); the files in `step-10-skills-over-mcp`; git (tracked files, tags, changes); `npm run typecheck`, `npm test` and the architecture check; the live /mcp URL, called without signing in

## Exceptions to look into (22)

- [ ] NOTES.md: no `Practice:` line: step 22's scorer reads it (not graded)
- [ ] NOTES.md: no YouTube, Loom, Google Drive or Vimeo link: this step ends a milestone and needs its defence
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a secret assigned in code or config: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] The bootcamp's stack and tenancy rules (AGENTS.md): cloudflare.config.ts still sets nodejs_compat
- [ ] The bootcamp's stack and tenancy rules (AGENTS.md): a schema has an ID field that may let the caller choose the company or user: `step-10-skills-over-mcp/src/auth/sso-setup.ts` line 182 (`companyId`); `step-10-skills-over-mcp/src/tools/whoami.ts` line 21 (`companyId`); `step-10-skills-over-mcp/src/tools/whoami.ts` line 21 (`userId`) (fine only if it isn't a tool's input)
- [ ] The bootcamp's stack and tenancy rules (AGENTS.md): 3 files import the driver: `step-10-skills-over-mcp/src/sales/create-order.ts`, `step-10-skills-over-mcp/src/db/client.ts`, `step-10-skills-over-mcp/src/db/tenant.ts`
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

**NOTES.md**

| Check | Result |
| --- | --- |
| NOTES.md starts with the live /mcp URL | yes |
| The URL is this step's Worker | yes |
| A Route line (one route kept) | yes |
| An Hours line with your hours | yes |
| Practice answers line (`Practice: 1 B, 2 D, …`) | **no**: no `Practice:` line: step 22's scorer reads it (not graded) |
| A defence video link | **no**: no YouTube, Loom, Google Drive or Vimeo link: this step ends a milestone and needs its defence |
| Reflection: what you learned | yes |
| Reflection: what was hard and how you got past it | yes |
| Reflection: what you will learn next on your own | yes |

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
| Tag step-10-done | yes |
| Everything is committed | not checked: 1 changed or new file(s) not committed yet (review them in GitHub Desktop) |

**Secrets**

| Check | Result |
| --- | --- |
| `step-10-skills-over-mcp/.dev.vars` line 39 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/.dev.vars` line 48 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/.dev.vars` line 53 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/.dev.vars` line 54 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/.dev.vars` line 10 | **no**: looks like a secret assigned in code or config: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/.dev.vars.example` line 53 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/.dev.vars.example` line 54 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/.dev.vars.production` line 1 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/.dev.vars.production` line 2 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/step-check-review.md` line 14 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/vitest.config.ts` line 25 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/test/db-url.test.ts` line 6 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/test/db-url.test.ts` line 31 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/test/db-url.test.ts` line 32 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-10-skills-over-mcp/test/db-url.test.ts` line 33 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |

**The bootcamp's stack and tenancy rules (AGENTS.md)**

| Check | Result |
| --- | --- |
| No wrangler config: the step is configured in cloudflare.config.ts | yes |
| No wrangler dependency | yes |
| compatibilityDate is set in cloudflare.config.ts | yes |
| No nodejs_compat flag (on by default from 2026-08-04) | **no**: cloudflare.config.ts still sets nodejs_compat |
| The Worker is named learn-mcp-step-10 | yes |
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
| No tool input takes a company or user ID | **no**: a schema has an ID field that may let the caller choose the company or user: `step-10-skills-over-mcp/src/auth/sso-setup.ts` line 182 (`companyId`); `step-10-skills-over-mcp/src/tools/whoami.ts` line 21 (`companyId`); `step-10-skills-over-mcp/src/tools/whoami.ts` line 21 (`userId`) (fine only if it isn't a tool's input) |
| Migrations force row-level security | yes |
| No role is given BYPASSRLS | yes |
| The company is set per transaction with set_config | yes |
| Only a small tenant/data module imports the database driver | **no**: 3 files import the driver: `step-10-skills-over-mcp/src/sales/create-order.ts`, `step-10-skills-over-mcp/src/db/client.ts`, `step-10-skills-over-mcp/src/db/tenant.ts` |
| A cross-tenant test suite is in the step | yes |

**Typecheck, tests and architecture (--run)**

| Check | Result |
| --- | --- |
| `npm run typecheck` passes | yes |
| `npm test` passes | yes |
| `test` summary | yes: Test Files  28 passed (28) / Tests  471 passed (471) / Duration  475.14s (tests 95%, transform 4%, setup 1%) |

**The live server (--live)**

| Check | Result |
| --- | --- |
| The live server refuses a call without sign-in | yes |
| It answers 401 without a token | **no**: it answered HTTP 403, not 401: clients only start sign-in on a 401 |
| The 401 names its resource metadata (WWW-Authenticate) | **no**: no `resource_metadata="…"` in the WWW-Authenticate header, so Claude and ChatGPT can't find where to sign in |
| It refuses a made-up token | yes |
| Tools behind sign-in | not checked: the checker never signs in, so test them yourself in Claude and ChatGPT (your screenshots) |

**Saved checker reports**

| Check | Result |
| --- | --- |
| `step-10-skills-over-mcp/step-check.md` is unedited | yes |


Seal (lets `stepcheck` confirm this report is unedited): 9a972d3e03a1e817
