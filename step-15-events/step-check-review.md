# Check of step 15

Checked again on 30 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). Part 2 is Claude's reading, with its place in the files.

**Where it ran:** the project thread, with `--run` and `--live`. The typecheck and all 772 tests passed.

## 1. What the code found

19 exceptions:

- [ ] **The defence video is missing.** Step 15 ends a milestone, and `NOTES.md` says "not recorded yet". It is pass or fail.
- [ ] **"no `Practice:` line".** The practice questions aren't done. They aren't graded.
- [ ] **"Secrets: looks like …".** The real values are in `.dev.vars` and `.dev.vars.production`, which git ignores. The others are placeholders in `.dev.vars.example` and invented values in the tests and `vitest.config.ts`.
- [ ] **"a schema has an ID field …".** A false alarm: in `src/tools/whoami.ts` it is in the output, and its input is empty. In `src/auth/sso-setup.ts` it is a web form for a signed-in admin, not a tool.
- [ ] **"HTTP 403, not 401"** and **"no `resource_metadata`".** A false alarm: Cloudflare blocks the checker's Python client. The same call with `curl` gets 401 and names the resource metadata.

## 2. Claude's review, item by item

| Submission checklist | Evidence |
| --- | --- |
| Fork synced, code pushed | Merged with the bootcamp on 29 December 2026. The server's code is that of the tag `step-15-done`. One later commit changed only tests, so that they make their own webhook secrets |
| No secrets committed | See part 1 |
| Deployed, and `/mcp` works | It refuses a caller without a sign-in, and a made-up token |
| Tenant isolation | "through events: polling, list_recent_events, a forged queue message or a webhook" (`tests/tenancy/cross-tenant.test.ts`, line 408) |
| Works in Claude | `claude.png`: Claude Code reported a new order without being asked. `NOTES.md` records that claude.ai and Claude Desktop don't support Events yet |
| Works in ChatGPT | `chatgpt.png`: the subscription failed on ChatGPT's side, and the fallback tool found the new order |
| Defence video | **Missing** |
| `NOTES.md` starts with the live URL | Line 1 |
| Reflection | Three lines at the end of `NOTES.md` |
| Tagged | `step-15-done` |

## 3. Not checked

ChatGPT receiving an event by webhook, because it can't subscribe yet.
