# Check of step 10

Checked again on 30 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). Part 2 is Claude's reading, with its place in the files.

**Where it ran:** the project thread, with `--run` and `--live`. The typecheck and all 471 tests passed.

## 1. What the code found

22 exceptions:

- [ ] **The defence video is missing.** Step 10 ends a milestone, and `NOTES.md` says "not done yet". It is pass or fail.
- [ ] **"no `Practice:` line".** The practice questions aren't done. They aren't graded.
- [ ] **"Secrets: looks like …".** The real values are in `.dev.vars` and `.dev.vars.production`, which git ignores. The others are placeholders in `.dev.vars.example` and invented values in the tests and `vitest.config.ts`. One came from the earlier version of this review, which quoted an invented value.
- [ ] **"still sets nodejs_compat".** A false alarm: the only match is a comment in `cloudflare.config.ts` that says the flag isn't needed.
- [ ] **"a schema has an ID field …".** A false alarm: in `src/tools/whoami.ts` it is in the output, and its input is empty. In `src/auth/sso-setup.ts` it is a web form for a signed-in admin, not a tool.
- [ ] **"3 files import the driver".** `src/sales/create-order.ts` imports only a type. `src/db/client.ts` and `src/db/tenant.ts` are the database module.
- [ ] **"HTTP 403, not 401"** and **"no `resource_metadata`".** A false alarm: Cloudflare blocks the checker's Python client. The same call with `curl` gets 401 and names the resource metadata.

## 2. Claude's review, item by item

| Submission checklist | Evidence |
| --- | --- |
| Fork synced, code pushed | Merged with the bootcamp on 29 December 2026. The server's code is that of the tag `step-10-done` |
| No secrets committed | See part 1 |
| Deployed, and `/mcp` works | It refuses a caller without a sign-in, and a made-up token |
| Tenant isolation | `tests/tenancy/cross-tenant.test.ts` asks for each company's playbook as the other company, and gets nothing of theirs |
| Works in Claude | `claude.png`: Claude loaded the `monthly-sales-review` skill and the company's playbook |
| Works in ChatGPT | `chatgpt.png`: the playbook of Omar's company only. `NOTES.md` records that ChatGPT didn't show a skill as loaded, which the checklist allows |
| Defence video | **Missing** |
| `NOTES.md` starts with the live URL | Line 1 |
| Reflection | Three lines at the end of `NOTES.md` |
| Tagged | `step-10-done` |

## 3. Not checked

A member, not an admin, trying to change the playbook in a real chat app.
