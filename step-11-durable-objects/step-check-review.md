# Check of step 11

Checked again on 30 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). Part 2 is Claude's reading, with its place in the files.

**Where it ran:** the project thread, with `--run` and `--live`. The typecheck and all 507 tests passed.

## 1. What the code found

19 exceptions:

- [ ] **"no `Practice:` line".** The practice questions aren't done. They aren't graded.
- [ ] **"Secrets: looks like …".** The real values are in `.dev.vars` and `.dev.vars.production`, which git ignores. The others are placeholders in `.dev.vars.example` and invented values in the tests and `vitest.config.ts`.
- [ ] **"a schema has an ID field …".** A false alarm: in `src/tools/whoami.ts` it is in the output, and its input is empty. In `src/auth/sso-setup.ts` it is a web form for a signed-in admin, not a tool.
- [ ] **"3 files import the driver".** `src/sales/create-order.ts` imports only a type. `src/db/client.ts` and `src/db/tenant.ts` are the database module.
- [ ] **"HTTP 403, not 401"** and **"no `resource_metadata`".** A false alarm: Cloudflare blocks the checker's Python client. The same call with `curl` gets 401 and names the resource metadata.

## 2. Claude's review, item by item

| Submission checklist | Evidence |
| --- | --- |
| Fork synced, code pushed | Merged with the bootcamp on 29 December 2026. The server's code is that of the tag `step-11-done` |
| No secrets committed | See part 1 |
| Deployed, and `/mcp` works | It refuses a caller without a sign-in, and a made-up token |
| Tenant isolation | "never shares an object between two users with the same user ID in different companies" (`test/user-state.test.ts`, line 24). The cross-tenant suite also attacks the draft tools |
| Works in Claude | `claude.png` (a draft built and submitted) and `claude-rate-limit.png` |
| Works in ChatGPT | `chatgpt.png`, `chatgpt-submit.png` and `chatgpt-rate-limit.png` |
| `NOTES.md` starts with the live URL | Line 1 |
| Reflection | Three lines at the end of `NOTES.md`. The points are Rehan's, and Claude wrote them up |
| Tagged | `step-11-done` |

## 3. Not checked

Nothing else that the checklist asks for.
