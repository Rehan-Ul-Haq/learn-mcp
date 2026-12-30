# Check of step 9

Checked again on 30 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). Part 2 is Claude's reading, with its place in the files.

**Where it ran:** the project thread, with `--live` and without `--run`. The code hasn't changed since the test runs of 21 December, recorded in `NOTES.md`: all 447 passed the first time, and 445 of 447 the second, when the database dropped a connection.

## 1. What the code found

- [ ] **"no `Practice:` line"**. `NOTES.md` says "Practice: not done yet". It isn't graded.
- [ ] **"Secrets: looks like …"**. The real values are in `.dev.vars` and `.dev.vars.production`, which git ignores. The others are placeholders in `.dev.vars.example` and invented strings in the tests.
- [ ] **"still sets nodejs_compat"**. A false alarm: the only match is a comment in `cloudflare.config.ts` that says the flag isn't needed.
- [ ] **"a schema has an ID field …"**. A false alarm: in `src/tools/whoami.ts` it is in the output. In `src/auth/sso-setup.ts` it is a web form for a signed-in admin, not a tool.
- [ ] **"3 files import the driver"**. `src/sales/create-order.ts` imports only a type. `src/db/client.ts` and `src/db/tenant.ts` are the database module.
- [ ] **"HTTP 403, not 401"** and **"no `resource_metadata`"**. A false alarm: Cloudflare blocks the checker's Python client. The same call with `curl` gets 401.

## 2. Claude's review, item by item

| Submission checklist | Evidence |
| --- | --- |
| Fork synced, code pushed | Merged with the bootcamp on 29 December 2026. The code is that of the tag `step-09-done` |
| No secrets committed | See part 1 |
| Deployed, and `/mcp` works | It answers, and refuses a caller without a sign-in and a made-up token |
| Tenant isolation | `tests/tenancy/cross-tenant.test.ts` attacks `open_order_form` and the three screens as another company |
| Works in Claude and in ChatGPT, with pictures | `claude.png` and `chatgpt.png`, and the table of client checks in `NOTES.md` |
| `NOTES.md` starts with the live URL | Line 1 |
| Reflection | Three lines at the end of `NOTES.md` |
| Tagged | `step-09-done` |

## 3. Not checked

What `NOTES.md` marks as NOT RUN: in both apps, the order form with its Save button, a tool error on screen, light mode and the keyboard.
