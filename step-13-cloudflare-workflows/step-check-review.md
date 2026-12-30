# Check of step 13

Checked again on 30 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). Part 2 is Claude's reading, with its place in the files.

**Where it ran:** the project thread, with `--run` and `--live`. The typecheck and all 587 tests passed.

## 1. What the code found

20 exceptions:

- [ ] **"no `Practice:` line".** The practice questions aren't done. They aren't graded.
- [ ] **"Secrets: looks like …".** The real values are in `.dev.vars` and `.dev.vars.production`, which git ignores. The others are placeholders in `.dev.vars.example` and invented values in the tests and `vitest.config.ts`. Two came from the earlier version of this review, which quoted an invented value.
- [ ] **"a schema has an ID field …".** A false alarm: in `src/tools/whoami.ts` it is in the output, and its input is empty. In `src/auth/sso-setup.ts` it is a web form for a signed-in admin, not a tool.
- [ ] **"HTTP 403, not 401"** and **"no `resource_metadata`".** A false alarm: Cloudflare blocks the checker's Python client. The same call with `curl` gets 401 and names the resource metadata.

## 2. Claude's review, item by item

| Submission checklist | Evidence |
| --- | --- |
| Fork synced, code pushed | Merged with the bootcamp on 29 December 2026. The server's code is that of the tag `step-13-done` |
| No secrets committed | See part 1 |
| Deployed, and `/mcp` works | It refuses a caller without a sign-in, and a made-up token |
| Tenant isolation | `tests/tenancy/cross-tenant.test.ts` tries another company's report with `get_report_status` and `approve_report`, and both are refused |
| Authority at run time | "is refused, not published, when the approver is demoted between approval and publish" (`test/sales-report-workflow.test.ts`, line 251) |
| Works in Claude | `claude.png`: a report started, checked and approved |
| Works in ChatGPT | `chatgpt.png` and `chatgpt-2.png`: the same, until it was published |
| `NOTES.md` starts with the live URL | Line 1 |
| Reflection | Three lines at the end of `NOTES.md`, in Rehan's own words. Claude corrected the spelling and grammar |
| Tagged | `step-13-done` |

## 3. Not checked

Why one of the four full test runs on 22 December failed 4 tests in `test/sales-report-workflow.test.ts`. The other three passed, and so did this one.
