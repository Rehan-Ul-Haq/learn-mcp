# Check of step 16

Checked again on 30 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). Part 2 is Claude's reading, with its place in the files.

**Where it ran:** the project thread, with `--run` and `--live`. The typecheck and all 866 tests passed.

## 1. What the code found

18 exceptions:

- [ ] **"no `Practice:` line".** The practice questions aren't done. They aren't graded.
- [ ] **"Secrets: looks like …".** The real values are in `.dev.vars` and `.dev.vars.production`, which git ignores. The others are placeholders in `.dev.vars.example` and invented values in `test/db-url.test.ts` and `vitest.config.ts`.
- [ ] **"a schema has an ID field …".** A false alarm: in `src/tools/whoami.ts` it is in the output, and its input is empty. In `src/auth/sso-setup.ts` it is a web form for a signed-in admin, not a tool (`NOTES.md`, line 65).
- [ ] **"HTTP 403, not 401"** and **"no `resource_metadata`".** A false alarm: Cloudflare blocks the checker's Python client. The same call with `curl` gets 401 and names the resource metadata (`refused-token.png` shows the header).

## 2. Claude's review, item by item

| Submission checklist | Evidence |
| --- | --- |
| Fork synced, code pushed | Merged with the bootcamp on 29 December 2026. The server's code is that of the tag `step-16-done` |
| No secrets committed | See part 1. `test/secrets.test.ts` checks the logs and the tool results |
| Deployed, and `/mcp` works | It refuses a caller without a sign-in, and a made-up token |
| `SECURITY.md`, with each fix and its test | 20 risks. `test/security-md.test.ts` fails if a risk is still planned or a test file it names is missing |
| Destructive tools ask for confirmation | `test/confirm.test.ts`: "refuses a requestState that was changed", "after 5 minutes" and "replayed by an admin of another company". The two-call fallback has its own tests |
| Tenant isolation | Guessed IDs and shared caches in `tests/tenancy/cross-tenant.test.ts`, injected company names in `test/tenant-context.test.ts`, and a user removed or demoted mid-run in `test/sales-report-workflow.test.ts` and `test/events.test.ts` |
| Works in Claude | `claude.png` and `claude-2.png` (the confirmation form) |
| Works in ChatGPT | `chatgpt.png` and `chatgpt-2.png` |
| A refused request, and the injection test passing | `refused-token.png` (`invalid_token`) and `injection-test.png` (6 passed) |
| `NOTES.md` starts with the live URL | Line 1 |
| Reflection | Three lines at the end of `NOTES.md` |
| Tagged | `step-16-done` |

## 3. Not checked

The tools behind the sign-in, beyond the pictures: the checker never signs in.
