# Check of step 14

Checked again on 30 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). Part 2 is Claude's reading, with its place in the files.

**Where it ran:** the project thread, with `--run` and `--live`. The typecheck and all 611 tests passed.

## 1. What the code found

19 exceptions:

- [ ] **"no `Practice:` line".** The practice questions aren't done. They aren't graded.
- [ ] **"Secrets: looks like …".** The real values are in `.dev.vars` and `.dev.vars.production`, which git ignores. The others are placeholders in `.dev.vars.example` and invented values in the tests and `vitest.config.ts`. One came from the earlier version of this review, which quoted an invented value.
- [ ] **"a schema has an ID field …".** A false alarm: in `src/tools/whoami.ts` it is in the output, and its input is empty. In `src/auth/sso-setup.ts` it is a web form for a signed-in admin, not a tool.
- [ ] **"HTTP 403, not 401"** and **"no `resource_metadata`".** A false alarm: Cloudflare blocks the checker's Python client. The same call with `curl` gets 401 and names the resource metadata.

## 2. Claude's review, item by item

| Submission checklist | Evidence |
| --- | --- |
| Fork synced, code pushed | Merged with the bootcamp on 29 December 2026. The server's code is that of the tag `step-14-done` |
| No secrets committed | See part 1 |
| Deployed, and `/mcp` works | It refuses a caller without a sign-in, and a made-up token |
| Tenant isolation | "refuses another company's and a colleague's task ID, and a made-up one, with -32602" (`test/report-tasks.test.ts`, line 164) |
| Authority at run time | "cancels the task, with the reason, when its user is removed from the company while it waits" (`test/report-tasks.test.ts`, line 258) |
| Works in Claude and in ChatGPT | Three pictures from Claude and five from ChatGPT, using the fallback tools. `NOTES.md` says that "neither client declared the Tasks extension", which the checklist allows |
| `NOTES.md` starts with the live URL | Line 1 |
| Reflection | Three lines at the end of `NOTES.md`, in Rehan's own words. Claude corrected the spelling and grammar |
| Tagged | `step-14-done` |

## 3. Not checked

A real task in a chat app, because neither supports Tasks yet. The tests cover it.
