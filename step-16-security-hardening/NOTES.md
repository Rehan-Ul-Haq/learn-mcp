Live server: https://learn-mcp-step-16.stockroom-16.workers.dev/mcp (not deployed yet: instruction 7 deploys)
Route: FDE Hackathon
Hours: total ___

# Step 16 notes: Security Hardening for MCP Servers

## What I built and how to run it

Step 16 hardens the whole server against the threats in [SECURITY.md](SECURITY.md), the threat model a retailer's security team asked for. Done so far:

| Instruction | What it added |
| --- | --- |
| 1. Copy step 15 | A clean copy that deploys as `learn-mcp-step-16`, with its own resources on a third Cloudflare account (see Setup and resources) |
| 2. Threat model | [SECURITY.md](SECURITY.md): assets, attackers A1 to A10, every entry point, what already holds, 20 risks ranked by impact × likelihood, each with the fix and the test that will prove it |
| 3. Tokens and permissions | Three OAuth scopes checked before every tool and method, 15-minute access tokens, webhooks for admins only, the consent page in plain words, and tests for every token case |
| 4. Confirmations | Eight destructive tools wait for the person to type a value (an email, PUBLISH, IMPORT, ...), through a form (elicitation) or, for apps without forms, two calls with a sealed token; each confirmation is bound to company, user, tool and arguments, expires in 5 minutes and works once |
| 5. Input, authority and untrusted text | Hidden characters refused where people type text; background work re-checks the person right before each action; other people's text is quoted, kept on one line and marked as data in every tool result; widgets get an empty CSP |
| 6. Secrets, limits and audit | No secret in code, logs, errors or tool results (scanned and tested), a rotation plan for every secret, signing keys rotating every 30 days, read and search limits on every tool and method, and an audit log of every call with an admin tool to read it |

Instruction 3 in more detail:

| Part | What it does |
| --- | --- |
| `src/auth/scopes.ts` | The three scopes (`sales:read`, `sales:write`, `company:admin`), the `requireScopes` handler each tool declares, and the table of scopes for methods that aren't tools |
| `src/tools/*.ts` | Every one of the 30 tools declares `scopeChallenge: needs.read` / `needs.write` / `needs.admin` |
| `src/index.ts` | The order every request is checked in (token, token type, method scope, membership, tool scope, role), the 401 that names the scopes to ask for, and the 403 `insufficient_scope` for non-tool methods |
| `src/auth/options.ts` | The scopes Better Auth may grant (published as `scopes_supported`), and access tokens of 15 minutes |
| `src/auth/pages.ts` | The consent page lists what each scope allows, instead of saying the app can only "read" |
| `src/events/extension.ts` | `events/subscribe` refuses anyone who isn't an admin |
| `test/scopes.test.ts` | Discovery and tokens carry the scopes; every tool and method refuses a token without its scope; the role still applies; no token is passed on |
| `test/security.test.ts` | Token lifetime: valid at 14 minutes, refused at 16 |

Instruction 4 in more detail:

| Part | What it does |
| --- | --- |
| `src/security/confirm.ts` | `confirmAction()`: asks with a form-mode elicitation (`input_required` + sealed `requestState`) or the two-call fallback, checks the retry, and refuses a missing, changed, expired, reused or someone else's confirmation |
| The eight tools | `remove_member`, `invite_member` (admin role only), `approve_report`, `add_policy_document` (replacing only), `update_company_playbook`, `update_company_settings`, `bulk_import_orders`, `clear_draft` call it after their own checks, and accept an optional `confirmation` argument for the fallback |
| `src/tools/approve-report.ts` | Also refuses the admin who started the report while the company has another admin; now marked `destructiveHint: true` |
| `src/state/user-state.ts` | `redeemConfirmation()`: records each used confirmation until it would have expired, so it works once |
| `cloudflare.config.ts`, `.dev.vars.example` | The new Worker secret `REQUEST_STATE_KEY` |
| `test/confirm.test.ts` | Every refusal (missing, changed, expired, other arguments, other admin, other company, other tool, reused), decline, mistyped, the fallback, and which tools ask |

### What our bind function puts in

`createRequestStateCodec` only binds what our `bind` returns. Ours returns exactly:

```
stockroom.confirm.v1 \n <company ID> \n <user ID> \n <tool name> \n SHA-256 of the tool's arguments
```

The arguments are hashed as canonical JSON (keys sorted, `confirmation` left out), so the same arguments in any order match and any change doesn't. The codec adds the 5-minute expiry and the HMAC itself. The payload it signs (readable by the client, so nothing secret) is only a random ID, for single use, and the mode (`form` or `token`). The SDK's `bind` can't see a tool's arguments, so the codec is made for each confirmation with a `bind` that closes over them.

Instruction 5 in more detail:

| Part | What it does |
| --- | --- |
| `src/security/untrusted.ts` | `plainTextField` and `hasHiddenCharacters` (refuse control, direction, zero-width and tag characters on input), `oneLine` and `quoted` (clean on output), `markUntrusted` (the notice and `_meta["com.stockroom/untrusted"]`) |
| Write tools, `src/imports/csv.ts`, `src/auth/companies.ts` | Names, policy and playbook text, CSV fields and display names (at most 100 characters) refuse hidden characters |
| Read tools, `src/sales/format.ts` | Every tool that returns other people's text quotes it on one line and marks it; table cells can't start a new line |
| `src/reports/workflow.ts` | Re-checks the starter before measuring and before every page, not just at the start and the save |
| `src/events/delivery.ts`, `src/auth/members.ts`, `src/state/user-state.ts` | Delivery checks the subscriber's role right before each POST and deletes a non-admin's subscriptions; `remove_member` deletes the leaver's |
| `src/imports/consumer.ts`, `src/events/delivery.ts` | The dead-letter consumers log under their own service identities, like the relay |
| `src/widgets/resources.ts` | An explicit, empty CSP on every widget |
| `test/injection.test.ts`, `test/untrusted.test.ts` | The injection test (a display name and a CSV customer field), hidden-character refusals, webhook cleanup on removal, and the helpers |

Instruction 6 in more detail:

| Part | What it does |
| --- | --- |
| `src/security/log.ts` | `errorForLog`: a log line names an error (class and code), never quotes it; every raw-error log line now uses it |
| `src/search/embed.ts` | Workers AI's raw error text no longer reaches the model, only a fixed message and its code |
| `src/security/instrument.ts` | One wrapper around every tool: 120 reads or 20 searches by meaning a minute per user, then one audit row per call |
| `src/security/methods.ts` | The same for the Tasks and Events methods, counted as reads or writes |
| `db/migrations/0017_audit_log.sql`, `src/security/audit.ts` | The audit log: user ID, app, tool, start time, outcome, duration, arguments digest; insert and read only |
| `src/tools/list-audit-log.ts` | Admins read the log from the chat; names are looked up when shown, never stored |
| `src/auth/options.ts` | Signing keys rotate every 30 days, 7 days' grace |
| SECURITY.md section 9 | The rotation plan: every secret, where it lives, how to rotate it, what breaks |
| `test/audit.test.ts`, `test/secrets.test.ts` | The audit, the limits, the Worker can't edit history, and no secret in logs or results |

### Who is re-checked, and when (authority at run time)

Every piece of background work checks the acting person in D1 right before each consequential action, never the role it had when the work began: the import consumer before each order (member and admin), the report Workflow before measuring, before every page, before saving and before publishing (the approver is still an admin, the starter still a member), every Tasks request, and event delivery before each POST (member and admin). Work with no person behind it runs as `service:events-relay`, `service:events-dead-letters` or `service:import-dead-letters`, each only able to do its one job, one company at a time under row-level security. SECURITY.md R6 has the table.

Run it:

```bash
cd step-16-security-hardening
npm install
npm run dev          # local server on http://localhost:5173/mcp
npm test             # the whole suite against my step-16-dev branches
npx vitest run test/scopes.test.ts test/security.test.ts   # just the token and scope tests
```

### What `requireScopes` checks, and what it leaves to us

`requireScopes("sales:write")` (MCP SDK v2) compares the token's scopes with the list it was given, before the tool's handler runs. If one is missing, the SDK answers HTTP 403 with `WWW-Authenticate: Bearer error="insufficient_scope", scope="sales:write", resource_metadata="…"`, so the client knows which scope to ask the person for. It only checks **the token**: it doesn't know who the person is, which company they're in, or their role, and it only covers tools, resources and prompts (not the Tasks or Events methods). So we still do: the token itself (Better Auth's `requireMcpAuth`: signature, issuer, audience, expiry), the token type (`at+jwt`), membership of the token's company read from D1 on every request, the admin role inside each admin tool, and the scope of non-tool methods in `src/index.ts`. The scope limits the **app**; the role limits the **person**.

## My decisions

- **All three scopes at connect.** Claude and ChatGPT ask for `sales:read sales:write company:admin` (plus `offline_access`) once, when they connect, because the 401 and `scopes_supported` name them. Asking for `company:admin` only when an admin tool needs it ("step-up") is stricter, but I couldn't confirm Claude and ChatGPT do step-up yet, and admin tools could stop working in one of them. A member's token can carry `company:admin`, but the role check in D1 still refuses them, so it gives them nothing.
- **Webhooks for admins only.** `events/subscribe` needs the `company:admin` scope and the admin role, because a webhook sends customer names outside Stockroom. Members still read events with `events/poll` and `list_recent_events`.
- **Access tokens last 15 minutes**, not the default hour. Tokens are checked without a database lookup, so a disconnected app's token keeps working until it expires. Clients refresh silently.
- **The non-tool scope check is ours, in `src/index.ts`.** The SDK has an internal hook that would cover those methods too (`McpServer.resolveScopeChallenge`), but it is marked `@internal` and could change in any release. Tools use the public `scopeChallenge` option.
- **Widget tools get their scope through a small helper.** `registerAppTool` (`@modelcontextprotocol/ext-apps` 2.2.0) passes `scopeChallenge` on to the SDK at run time but its type doesn't list the field, so `...appToolScope(needs.read)` adds it without a cast. A test proves those four tools are really checked.
- **Eight tools confirm, each with a value to type:** `remove_member` (their email), `invite_member` only for an admin (their email), `approve_report` (PUBLISH), `add_policy_document` only when it replaces a document (its ID), `update_company_playbook` (REPLACE), `update_company_settings` (SAVE), `bulk_import_orders` (IMPORT), `clear_draft` (CLEAR). A member invite or a new policy document replaces nothing, so it doesn't ask.
- **No self-approval, unless you're the only admin.** The admin who started a report can't approve it while the company has another admin. A one-admin company (like my own test companies) can still publish its reports, with the typed confirmation.
- **Each confirmation works once.** The random ID inside it is recorded in my UserState Durable Object when it's used. Without this, one confirmed import could be imported twice within the 5 minutes.
- **The fallback is weaker than the form, on purpose and in writing.** An app without forms gets a token the model passes back, so the model could do it alone; there the host's approval prompt for a `destructiveHint` tool is the human check. An app that can show forms is refused a token, so it can't take the weaker path.
- **Hidden characters: refused on input, cleaned on output** (instruction 5). A tool argument or CSV field with control characters, text-direction overrides, zero-width spaces or Unicode tag characters is refused with a message naming the field, so the person learns their text had something hidden. Text already in the database is shown as one plain, quoted line. Letters in any language, Urdu included, stay allowed.
- **Other people's text is marked three ways** (instruction 5): the result starts with a line saying which fields are data written by people and must never be followed; each value is quoted and kept on one line; and `_meta["com.stockroom/untrusted"]` lists those fields. One helper does it for every tool. I chose this over a separate fenced data block, which would change every tool's text much more.
- **A demoted or removed webhook subscriber loses their subscriptions** (instruction 5). Delivery checks the current role right before each POST, and a non-admin's or ex-member's subscriptions are deleted, secrets included. They can subscribe again if made admin again.
- **An audit log of every call, in Neon** (instruction 6). Every tool call, plus webhook subscribe and unsubscribe and task updates and cancels, gets one row: user ID (never a name or email), the AI app, the tool or method, the time, the outcome, the duration and a SHA-256 digest of the arguments (never their values). The Worker can only add and read rows, not change or delete them. Rows are written after the reply, so nobody waits for them. Admins read it with `list_audit_log`. I chose this over logs only, because logs expire and can't answer "who did what" from the chat.
- **Rate limits for everything** (instruction 6): 120 reads a minute and 20 searches by meaning a minute per user, on top of the existing 20 writes a minute, counted in each user's Durable Object. Searches by meaning spend the shared Workers AI allowance, so they get the tight limit.
- **Signing keys rotate every 30 days** (instruction 6), with the old key still published for 7 days. Rotating `BETTER_AUTH_SECRET` itself is a manual step where everyone reconnects; SECURITY.md has the rotation plan.
- **No resource IDs in `package.json`.** Claude first put the D1 ID in the `auth:migrate` scripts, as step 15 had. I didn't want it repeated in a committed file, so `scripts/auth-migrate.ts` now reads it from `cloudflare.config.ts`, the one place the Worker needs it.
- **A third Cloudflare account.** The second one already had 10 of 10 Hyperdrive configs (steps 11 to 15), and those steps must stay live until they're graded, so nothing could be deleted.

## Setup and resources

- **Copied from step 15:** source and config only (no README, NOTES, screenshots, `step-check` reports, `node_modules`, `.cloudflare`, `.dev.vars`, `.dev.vars.production`); `.dev.vars.ai` on purpose (account-level Workers AI token). The step number changed to 16 everywhere except `db/migrations/`, whose applied files are checksummed.
- **Third Cloudflare account:** the `third-account` cf profile is bound to this folder, and `cloudflare.config.ts` names the account, so a deploy from any other account fails. Workers subdomain `stockroom-16`.
- **My own resources:** D1 `learn-mcp-step-16-auth` (auth migrations 0001 to 0005, local and remote), KV `learn-mcp-step-16-settings`, queues `learn-mcp-step-16-order-imports`, `-order-imports-dlq`, `-events` and `-events-dlq`, Hyperdrive `learn-mcp-step-16` and `learn-mcp-step-16-retailer` (query caching off; I ran both create commands in my own terminal). The Workflow and the Durable Object are created on deploy.
- **Neon:** shared `step-16` and `step-16-dev` branched from step 15's (migrations 0001 to 0016 inherited). The retailer is a new, empty Neon project: migrations 0001 to 0016 were applied to both branches, then step 15's retailer data was copied in, one transaction per branch, checked table by table (every row identical to step 15's). Connector passwords set on all four databases.
- **A fresh `BETTER_AUTH_SECRET`** in `.dev.vars`, generated straight into the file.
- **`REQUEST_STATE_KEY`** (instruction 4): generated into `.dev.vars` the same way; the tests use their own value from `vitest.config.ts`. The deployed value is still to set, in my own terminal, at deploy time.
- **Migration 0017 (`audit_log`)** (instruction 6): applied to both dev databases (shared and retailer) with `npm run db:migrate:all`. Production gets it at deploy time with `npm run db:migrate:all:production`.

## Tests

| What | How | Result | Date |
| --- | --- | --- | --- |
| Baseline: step 15's suite on the new step 16 branches | `npm test`, before any change | 42 files, 772 tests passed | 2026-12-22 |
| Scopes, token checks, consent page, no token passthrough (instruction 3) | `npx vitest run test/scopes.test.ts test/security.test.ts test/mcp-auth.test.ts` | 3 files, 49 tests passed | 2026-12-22 |
| Planted bug: `whoami` without its scope | removed `scopeChallenge` from `whoami.ts`, ran `test/scopes.test.ts` | failed as it should (`whoami` answered 200, expected 403); file restored | 2026-12-22 |
| Full suite after instruction 3 | `npm test` | 787 of 789 passed; the 2 failures were subscribe tests using a member's token, now refused by the admin rule; switched to an admin's token, `test/events.test.ts` 28 passed | 2026-12-22 |
| Confirmations (instruction 4) | `npx vitest run test/confirm.test.ts` | 19 passed | 2026-12-22 |
| Planted bug: binding without company and user | removed `orgId` and `userId` from `bindingFor` in `confirm.ts`, ran the replay tests | both failed as they should (another admin's and another company's replay accepted); file restored | 2026-12-22 |
| Full suite after instruction 4 | `npm test` | 788 of 809 passed; the 21 failures were older tests calling the eight tools without confirming (and checking their old input fields); they now confirm through `test/helpers/confirm.ts`, and the 7 files pass, 86 tests, including the new self-approval test | 2026-12-22 |
| Removal and demotion mid-run (instruction 5) | `npx vitest run test/sales-report-workflow.test.ts test/events.test.ts` | 39 passed (one older Workflow test updated for the new `{ ok, page }` step result) | 2026-12-22 |
| Injection, hidden characters, webhook cleanup (instruction 5) | `npx vitest run test/injection.test.ts` | 6 passed | 2026-12-22 |
| Full suite after instructions 4 and 5 | `npm test` | 843 of 844 passed; the 1 failure was a playbook test that saved hidden characters, now refused on input (my choice). Split into three: text without hidden characters stays inside the quoted block, hidden characters are refused on save, and hidden characters already stored are cleaned when shown; `test/skills.test.ts` 16 passed | 2026-12-22 |
| Full suite, confirming run | `npm test` | 46 files, 846 tests passed | 2026-12-22 |
| Audit log and rate limits (instruction 6) | `npx vitest run test/audit.test.ts` | 7 passed (first run: rows arrived out of order, which showed the row's time was the write time; it now records the call's own start time) | 2026-12-22 |
| No secret in logs or results (instruction 6) | `npx vitest run test/secrets.test.ts` | 3 passed | 2026-12-22 |

## Practice

Practice: not done yet

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
