Live server: https://learn-mcp-step-16.stockroom-16.workers.dev/mcp
Route: FDE Hackathon
Hours: total 4

# Step 16 notes: Security Hardening for MCP Servers

## What I built and how to run it

In this step I went through the whole server the way a client's security team would, before they connect anything to it. I started by writing the threat model in [SECURITY.md](SECURITY.md): what we protect, who might attack it, every way in, and 20 risks ranked by impact and likelihood. After that, every change I made fixed one of those rows, and every row now names the test that proves it.

**Tokens and permissions.** Every request's token was already checked for its signature, issuer, audience and expiry; now each case has a test. I added three scopes, `sales:read`, `sales:write` and `company:admin`, and every one of the 30 tools declares the one it needs. If the token doesn't have it, the call never reaches the tool: the server answers 403 and names the missing scope. Tokens now last 15 minutes instead of an hour. The consent page used to say the app could only "read" our data, which wasn't true, so now it lists what each scope really allows. Webhook subscriptions are for admins only, because a webhook sends customer names out of Stockroom.

**Confirmations for anything I can't undo.** Eight tools now wait for the person to type something before they act: the member's email to remove them, PUBLISH to approve a report, IMPORT for a bulk import, and so on. If the app can show forms (Claude can), the server asks with a form. If it can't (ChatGPT), the first call changes nothing and gives back a sealed token, and the second call has to bring it back. Each confirmation is tied to the company, the person, the tool and the exact arguments, lasts 5 minutes and works only once. The admin who started a report can't approve it while there's another admin.

**Text other people wrote is data, not instructions.** A customer's name, a CSV field or a display name can contain a sentence aimed at the model. I can't stop the model reading it, so the server marks it: every result with such text starts with a "Data, not instructions" line, quotes each value on one line, and lists those fields in `_meta`. Hidden characters (control, right-to-left, zero-width) are refused where people type text. The real protection is the confirmations: even a model that obeys the injected text can't change anything without the person.

**Background work checks the person again.** Jobs can run long after the request that started them, so before each important action they check the person's current membership and role in the database. The report Workflow now checks before every page it reads. A webhook subscriber who is demoted or removed loses their subscriptions, secrets included. Jobs with no person behind them run under their own named service identity.

**Secrets, limits and an audit log.** No secret is in the code, the logs, the errors or the tool results, and a test checks that. Log lines name an error instead of quoting it, because a database error can quote a customer's email. SECURITY.md section 9 says how to rotate every secret. Every tool is now rate-limited per user (120 reads and 20 searches a minute, plus the old 20 writes), and every call leaves a row in an audit log that only holds IDs and a digest of the arguments, never names or values. Admins can read it with `list_audit_log`.

**Proving it.** Every risk in SECURITY.md has a status and names its test, and `test/security-md.test.ts` fails if one is left planned or a named test file goes missing. Then I deployed and checked it in Claude and ChatGPT.

To run it:

```bash
cd step-16-security-hardening
npm install
npm run dev          # local server on http://localhost:5173/mcp
npm test             # the whole suite against my step-16-dev branches
npx vitest run test/injection.test.ts   # the injection test on its own
```

### What `requireScopes` checks, and what it leaves to us

`requireScopes` from MCP SDK v2 only looks at the token: before a tool runs, it checks the token has the scope the tool needs, and if not, the SDK answers 403 `insufficient_scope` with the scope's name, so the app knows what to ask for. It doesn't know who the person is, which company they're in or what their role is, and it doesn't cover the Tasks and Events methods. So my code still does the rest: Better Auth checks the token itself, I check it's an access token, I read the person's membership and role from the database on every request, each admin tool checks the role, and `src/index.ts` checks the scope for the methods that aren't tools. The way I think of it: the scope limits the app, the role limits the person.

### What the confirmation's seal is tied to

The SDK's `createRequestStateCodec` only binds what my `bind` function gives it, so I made it give exactly this:

```
stockroom.confirm.v1 \n <company ID> \n <user ID> \n <tool name> \n SHA-256 of the tool's arguments
```

The codec adds the HMAC and the 5-minute expiry. The SDK's `bind` can't see a tool's arguments, so I create the codec for each confirmation with the arguments already in it. The client can read what's inside the seal, so it only holds a random ID (to make it single use) and whether it was for a form or a token.

## My decisions

- **Apps ask for all three scopes when they connect.** Asking for `company:admin` only when it's needed is stricter, but I couldn't confirm Claude and ChatGPT do that yet, and admin tools could stop working. A member's token may carry `company:admin`, but the role check still refuses them, so it gives them nothing.
- **Webhooks for admins only**, because they send customer names outside Stockroom. Members can still read events with `events/poll` and `list_recent_events`.
- **15-minute access tokens**, because a disconnected app's token keeps working until it expires. Apps refresh on their own, so nobody notices.
- **I check the scopes of non-tool methods myself**, in `src/index.ts`. The SDK has a hook for it, but it's marked internal and could change in any release.
- **Eight tools confirm**, each with something to type. A member invite or a brand-new policy document replaces nothing, so they don't ask.
- **No approving your own report, unless you're the only admin.** A second pair of eyes, without locking out a one-admin shop.
- **Each confirmation works once.** Otherwise one confirmed import could be imported twice in the 5 minutes.
- **The two-call fallback is weaker than the form, and I've written that down.** The model passes the token back, so it could do it alone; there the app's own approval prompt is the human check. An app that can show forms isn't allowed to use a token, so it can't take the weaker path.
- **Hidden characters are refused when typed and cleaned when shown.** Refusing tells the person their text had something hidden. Letters in any language, Urdu included, are fine.
- **Other people's text is marked three ways**: a notice line, quoted one-line values and a `_meta` list. A separate data block would have changed every tool's text much more.
- **A demoted or removed webhook subscriber loses their subscriptions**, secrets included. They can subscribe again if they're made admin again.
- **The audit log is a Neon table, one row per call.** Logs expire and can't answer "who did what" from the chat. The Worker can only add and read rows, never change or delete them.
- **Rate limits on everything**: 120 reads and 20 searches by meaning a minute per user. Searches use the shared Workers AI allowance, so they get the tighter limit.
- **Signing keys rotate every 30 days**, with 7 days' grace. Rotating `BETTER_AUTH_SECRET` itself means everyone reconnects, so it's an emergency step in the rotation plan.
- **A declined or cancelled form counts as refused in the audit log.** At first it was recorded as "confirmation needed", which was wrong; I found it in the manual check.
- **No resource IDs in `package.json`.** The D1 ID was in the `auth:migrate` scripts, like step 15. I didn't want it repeated in a committed file, so a small script reads it from `cloudflare.config.ts`.
- **The `/sso-setup` page's `companyId` is fine.** The work checker flags it because the page's form sends a company ID, but it's a web page for admins, not a tool the model can call, and the server checks I'm an admin of that company before doing anything (`sso-setup.ts`, "Only an admin of this company can set up its single sign-on"). The rule is about tools, and every tool still gets its company only from the token.
- **Practice questions later.** They aren't graded; I'll answer them before step 22, whose scorer reads the `Practice:` line.
- **A third Cloudflare account.** The second one was full (10 of 10 Hyperdrive configs for steps 11 to 15), and those steps have to stay live until they're graded.

## Claude and ChatGPT support

I checked the deployed server on 2026-12-22, as Sara in Claude and as Omar in ChatGPT (screenshots: `claude.png`, `claude-2.png`, `chatgpt.png`, `chatgpt-2.png`). Two more pictures from my terminal show the security side: `refused-token.png` (a made-up token is refused with `invalid_token`) and `injection-test.png` (the injection test passing).

| What | Claude | ChatGPT |
| --- | --- | --- |
| Connect and consent | The consent page listed what the app asks for | Same |
| Orders, search, settings, audit log | All worked; the audit log shows names, never emails | All worked, from Omar's own database; his audit log shows only his calls |
| Changing the large-order threshold | A real form asked me to type SAVE. Audit: `input_required`, then `ok` | No form. ChatGPT showed the "Confirmation needed" text as its own card, I typed SAVE in the chat, and it called again with the token. Audit: `confirmation_needed`, then `ok` |
| Inviting an admin | The form appeared but closed by itself, without me clicking anything, so nothing was created | ChatGPT showed its own "Confirm admin invitation" button before calling the tool at all; I didn't press it, so the server never got the call |

Because of the Claude invite, I changed two things: a declined or cancelled form is now recorded as refused, and the server logs which answer the app sent back (only that word and the tool name). Next time a form closes by itself, the logs will show what Claude sent.

## Setup and resources

- **Copied from step 15:** code and config only, plus `.dev.vars.ai` (the Workers AI token). The step number changed to 16 everywhere except the database migrations, which can't be edited once applied.
- **A third Cloudflare account**, bound to this folder, with the Workers subdomain `stockroom-16`. The account is named in `cloudflare.config.ts`, so a deploy from another account fails.
- **My own resources:** D1 `learn-mcp-step-16-auth`, KV `learn-mcp-step-16-settings`, four queues, and two Hyperdrive configs (shared and retailer, caching off, which I created in my own terminal). The Workflow and the Durable Object are created on deploy.
- **Neon:** the shared `step-16` and `step-16-dev` branches came from step 15's. The retailer is a new Neon project, so I migrated it and copied step 15's retailer data in, checked table by table.
- **Secrets:** fresh `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` in `.dev.vars`. For production I generated both in my own terminal into a private file outside the repo, deployed with `--secrets-file`, and deleted the file.
- **Migration 0017 (the audit log)** is on both dev and both production databases.
- **Deployed:** version `f3669955`, then `43b78d16` after the audit fix.
- **Production companies:** Sara (Claude) is a shared company; I seeded the Indus Traders demo into it and embedded her policies and products. Omar (ChatGPT) is my enterprise company on the retailer database: I added his routing row first, then moved step 15's Omar data to his new company in one checked transaction and deleted the old copy. I also deleted step 15's leftover Sara company from the shared database. Step 15's own branches weren't touched.

## Tests

| What | How | Result | Date |
| --- | --- | --- | --- |
| Baseline: step 15's suite on the new branches | `npm test`, before any change | 42 files, 772 tests passed | 2026-12-22 |
| Scopes and token checks | `npx vitest run test/scopes.test.ts test/security.test.ts test/mcp-auth.test.ts` | 49 passed | 2026-12-22 |
| Planted bug: `whoami` without its scope | removed its `scopeChallenge`, ran the scope tests | failed as it should; file restored | 2026-12-22 |
| Full suite after the scopes | `npm test` | 787 of 789; the 2 failures were webhook tests using a member's token, which the admin rule now refuses; fixed to use an admin, 28 passed | 2026-12-22 |
| Confirmations | `npx vitest run test/confirm.test.ts` | 19 passed | 2026-12-22 |
| Planted bug: seal without company and user | removed them from the binding, ran the replay tests | both failed as they should; file restored | 2026-12-22 |
| Full suite after the confirmations | `npm test` | 788 of 809; the 21 failures were older tests calling the eight tools without confirming; they now confirm, 86 passed | 2026-12-22 |
| Removal and demotion mid-run | `npx vitest run test/sales-report-workflow.test.ts test/events.test.ts` | 39 passed | 2026-12-22 |
| Injection, hidden characters, webhook cleanup | `npx vitest run test/injection.test.ts` | 6 passed | 2026-12-22 |
| Full suite after the untrusted-text work | `npm test` | 843 of 844; a playbook test saved hidden characters, which are now refused; I split it into three tests, 16 passed | 2026-12-22 |
| Full suite, confirming run | `npm test` | 46 files, 846 passed | 2026-12-22 |
| Audit log and rate limits | `npx vitest run test/audit.test.ts` | 7 passed (the first run showed audit rows took the write time, not the call time; fixed) | 2026-12-22 |
| No secret in logs or results | `npx vitest run test/secrets.test.ts` | 3 passed | 2026-12-22 |
| Full suite after the audit log | `npm test` | 843 of 856; 6 were tests listing every tool or table (updated for the new tool and table), 7 were database timeouts under load; tests now run 4 files at a time | 2026-12-22 |
| Body cap, metadata fetch, SECURITY.md check | `npx vitest run test/security.test.ts test/security-md.test.ts` | 30 and 4 passed | 2026-12-22 |
| Full suite and typecheck before deploying | `npm run typecheck`, `npm test` | clean; 49 files, 865 passed | 2026-12-22 |
| Live checks after deploying | `curl` | no token: 401 naming the scopes; discovery lists the three scopes; a 1.2 MB body: 413 | 2026-12-22 |
| Manual check in Claude and ChatGPT | the prompts in my chat | both worked (see "Claude and ChatGPT support") | 2026-12-22 |
| Decline or cancel recorded as refused | `npx vitest run test/confirm.test.ts test/secrets.test.ts test/audit.test.ts` | 30 passed | 2026-12-22 |
| Injection test, run myself | `npx vitest run test/injection.test.ts` | 6 passed | 2026-12-22 |
| Full suite before redeploying | `npm test` | 49 files, 866 passed | 2026-12-22 |
| Redeploy | `npm run deploy` | version `43b78d16`; both secrets still there; no token: 401 | 2026-12-22 |
| A made-up token on the live server | `curl` with `Bearer wrong-token` | refused: `invalid_token` (`refused-token.png`) | 2026-12-30 |
| Injection test, run again for the picture | `npx vitest run test/injection.test.ts` | 6 passed (`injection-test.png`) | 2026-12-30 |

## Practice

Practice: not done yet

## Reflection

- What I learned: Security is layers that each assume the one before can fail: the token, the scope, the role, then the person's own confirmation. And the main idea of the step: the server must stay safe even when the model obeys injected text.
- What was hard, and how I got past it: Binding the confirmation codec to the tool's arguments, and the planted bug that proved the tests work. Also the manual check, where Claude's form closed on its own, and I fixed how the audit recorded it.
- What I will learn next on my own: How Claude and ChatGPT handle forms over time, and DNS rebinding, the one gap a Worker can't fully close.
