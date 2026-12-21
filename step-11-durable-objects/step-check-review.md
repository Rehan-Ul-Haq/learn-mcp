# Check of step-11-durable-objects before commit

Checked on 2026-12-21 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** your project thread, **without** `--run` (the typecheck and tests were running separately at the time) and without `--live` (the step isn't deployed yet). Run `stepcheck step-11 --run --live --save step-11-durable-objects/step-check.md` again before you tag.

## 1. What the code found

25 exceptions. For each one, in the code's own words, then the likely cause:

- [ ] **"`claude.png` is missing"** and **"`chatgpt.png` is missing"**. Likely because the step isn't deployed or tried in the clients yet; the checklist wants a draft built over several messages and submitted, plus the rate-limit error, in each.
- [ ] **"no `Route:` line, or more than one route left in it"** and **"no `Hours:` line with numbers"**. The lines are there but still placeholders: "Route: [FILL: Semester edition / On my own / FDE Hackathon, keep one]" (`NOTES.md`, line 2) and "Hours: [FILL: in class ___ · at home ___ · total ___]" (line 3).
- [ ] **"no `Practice:` line"**. Still a `[FILL]` placeholder (not graded; step 22's scorer reads it).
- [ ] **The three reflection lines "missing or empty"**. Empty on purpose: they are yours to write.
- [ ] **14 × "looks like a Postgres connection string with a password" / "a secret assigned in code or config"**. Likely false alarms for the commit, but check each:
  - `.dev.vars` (lines 10, 39, 47, 52, 53) and `.dev.vars.production` (lines 1, 2) hold your **real** strings and secret, but `git ls-files` lists neither, and the repo's `.gitignore` covers `.dev.vars` and `.dev.vars.*`. Keep it that way; never commit them.
  - `.dev.vars.example` lines 53 to 54 are placeholders ("ep-zzzz-zzzz.REGION…").
  - `vitest.config.ts` line 25 is `postgresql://missing:missing@127.0.0.1:9/missing`, a dummy.
  - `test/db-url.test.ts` lines 6 and 31 to 33: test strings, also in step 10.
- [ ] **"cloudflare.config.ts still sets nodejs_compat"**. Likely a false alarm: the only match is the comment "so no nodejs_compat flag is needed" (`cloudflare.config.ts`, line 24); there's no `compatibilityFlags` line. Rewording the comment would clear it; your call.
- [ ] **"a schema has an ID field that may let the caller choose the company or user"**. `whoami.ts` line 21 is in its `outputSchema`, and its input is `z.strictObject({})`; `sso-setup.ts` line 182 is the SSO setup page, not a tool. Same as step 10. None of the new step 11 tools has a company or user field.
- [ ] **"3 files import the driver"**. `src/sales/create-order.ts` has `import type { Client } from "pg"`, a type only; same as step 10.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced.** Can't tell from the files: check in GitHub Desktop.
- [ ] **All code in `step-11-durable-objects/` and pushed.** Evidence missing: the code's report says "17 changed or new file(s) not committed yet".
- [ ] **No secrets committed.** Evidence found: `.dev.vars` and `.dev.vars.production` are not tracked (above).
- [ ] **Deployed, `/mcp` works.** Evidence missing: "Live server: https://learn-mcp-step-11.rehan-panaversity.workers.dev/mcp   (not deployed yet)" (`NOTES.md`, line 1).
- [ ] **Tenant isolation.** Evidence found in the code:
  - the only place an object is named: "return namespace.getByName(tenantObjectName(ctx));" (`src/state/user-state-client.ts`, line 28), and `tenantObjectName` builds "`org:${checkId(ctx.orgId)}:user:${checkId(ctx.userId)}`" (`src/tenant/names.ts`, line 29);
  - the test "never shares an object between two users with the same user ID in different companies" (`test/user-state.test.ts`, line 24);
  - the cross-tenant suite now attacks the draft tools: "add_to_draft: [{ customer: target.customer, items: [{ product: target.product, quantity: 1 }] }]" (`tests/tenancy/cross-tenant.test.ts`, line 151), with `submit_draft` expected to be an error.

  "The cross-tenant suite still passes" needs `--run`.
- [ ] **Works in Claude.** Can't tell from the files.
- [ ] **Works in ChatGPT.** Can't tell from the files.
- [ ] **Screenshots.** Evidence missing (part 1).
- [ ] **NOTES.md starts with the live URL.** Evidence found: line 1. Remove "(not deployed yet)" once it is.
- [ ] **Reflection.** Evidence missing: the three lines are empty.
- [ ] **Tagged `step-11-done`.** Evidence missing: "not tagged yet".
- [ ] **Submitted through the form.** Can't tell from the files.

Then other leads:

- [ ] **NOTES.md isn't in your words yet.** Most of `NOTES.md` was drafted by Claude in this session. The template says "You write it yourself, in your own words: Claude may help you set up the headings, but the answers are yours." Rewrite the explanation and the decisions table in your own words before you commit.
- [ ] **The rate check comes before the admin check.** For example, "(await checkWriteLimit(ctx)) ??" (`src/tools/company-settings.ts`, line 56). A member at the limit sees the rate-limit message instead of "Forbidden". That was a deliberate choice; make sure you agree, and say why in `NOTES.md`.
- [ ] **The rate limit is proved with truly simultaneous calls.** "const results = await Promise.all(Array.from({ length: 25 }, () => state.takeWriteToken(T)));" (`test/rate-limit.test.ts`, line 40). This calls the object directly. The README also asks you to try the limit in the clients, where some clients run "parallel" calls one after another.
- [ ] **Old-account leftovers.** `NOTES.md` has "[FILL: date deleted]" for the old account's step 11 D1, KV and Hyperdrive. They aren't in this folder, but they are still on your first account.

## 3. Not checked

- The typecheck, the tests and the cross-tenant suite (no `--run` in this check).
- The live `/mcp` URL (not deployed), the deployed `BETTER_AUTH_SECRET`, Claude and ChatGPT, and the screenshots.

## 4. Your decisions

- [ ] **The `nodejs_compat` comment:** reword it, or leave it as a known false alarm (note it in `NOTES.md` if you leave it).
- [ ] **Rate check before or after the admin check:** keep the current order, or swap it. Record why in `NOTES.md`.
- [ ] **`add_to_draft` only adds:** fixing a wrong product means clearing the draft. Keep it, or ask for a "remove a product" option in your step thread.
- [ ] **Pin the account:** add your second account's ID as `accountId` in `cloudflare.config.ts`, so a deploy from the wrong account fails, or rely on the folder's `cf auth` profile.
