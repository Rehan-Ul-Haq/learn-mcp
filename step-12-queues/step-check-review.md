# Check of step-12-queues before commit

Checked on 2026-12-22 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** your project thread, with `--run` (typecheck and full test suite) and `--live` (the deployed `/mcp` URL, without signing in).

## 1. What the code found

18 exceptions. None needs a change to the code. For each one, in the code's own words, then the cause:

- [ ] **"no `Practice:` line"**. NOTES.md says "Practice: not done yet", which the checker doesn't count as answers. Not graded; step 22's scorer reads it once you take the fifteen questions.
- [ ] **14 × "looks like a Postgres connection string with a password" / "a secret assigned in code or config"**. False alarms for the commit:
  - `.dev.vars` (lines 10, 39, 48, 53, 54) and `.dev.vars.production` (lines 1, 2) hold your **real** strings and secret, but `git ls-files step-12-queues` lists neither (0 matches), and the repo's `.gitignore` covers `.dev.vars` and `.dev.vars.*`. Keep it that way; never commit them.
  - `.dev.vars.example` lines 53 and 54 are placeholders (a made-up `ep-zzzz-zzzz` host and the words `OWNER_PASSWORD` / `WRITTEN_BY_THE_SCRIPT`).
  - `vitest.config.ts` line 25 is the `MISSING` dummy: user and password "missing", on 127.0.0.1 port 9, so the test runtime can start without a database.
  - `test/db-url.test.ts` lines 6 and 31 to 33 are test strings for the URL checker, the same as in steps 10 and 11.
- [ ] **"a schema has an ID field that may let the caller choose the company or user"**. Not a tool input in either place:
  - `src/tools/whoami.ts` line 21 is in its `outputSchema`; its input is "inputSchema: z.strictObject({})" (line 20), so it takes no arguments at all.
  - `src/auth/sso-setup.ts` line 182 is the `/sso-setup` web page an admin uses in a browser, not an MCP tool. The server checks the session: "if (!companies.some((c) => c.id === companyId)) return fail(403, ...)" (line 227), and Better Auth checks again (line 252).
  - None of step 12's new tools has a company or user field: `bulk_import_orders` takes only `csv`, `get_import_status` only an optional `import_id`.
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata` in the WWW-Authenticate header"**. Cloudflare, not the Worker: the checker calls with Python's default user agent, and Cloudflare blocks it before the Worker runs ("error code: 1010", the account-wide issue in `learning/grading.md`, Part 4, item 0). The same request with `curl` gets **401** with `www-authenticate: Bearer resource_metadata="https://learn-mcp-step-12.rehan-panaversity.workers.dev/.well-known/oauth-protected-resource/mcp"`, and the checker's own line says "It refuses a made-up token: yes". Claude and ChatGPT aren't affected (both connected and imported).

Fixed during this check (gone from the final report): "4 files import the driver". `src/imports/store.ts` and `src/sales/create-order.ts` imported the pg `Client` **type**; they now import `DbClient` from `src/db/client.ts`, so only `src/db/` names the driver. Types are erased at build time, so the deployed Worker (version `3a05de21`) runs the same JavaScript.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fork synced.** Evidence found: `git rev-list --count HEAD..upstream/main` gave 0 on 2026-12-22.
- [ ] **All code in `step-12-queues/` and pushed.** Evidence missing: the code's report says "9 changed or new file(s) not committed yet" (NOTES.md, three screenshots, the second sample CSV, this review, `step-check.md`, and the three type-import files).
- [ ] **No secrets committed.** Evidence found: part 1; also no `hyperdrive.json` in the folder (deleted after both configs were made).
- [ ] **Deployed, `/mcp` works.** Evidence found: version `3a05de21` on the second account, producer and consumer for `learn-mcp-step-12-order-imports` and consumer for `-dlq`; 401 with `resource_metadata` by curl (part 1).
- [ ] **Tenant isolation: every message carries the envelope, the consumer re-checks it, an import can't write into another company.** Evidence found:
  - the message schema: "tenant: tenantEnvelopeSchema," (`src/imports/messages.ts`);
  - the consumer refuses an import that isn't the envelope's company and user: "if (!imported || imported.started_by !== userId) return { kind: \"mismatch\" };" (`src/imports/consumer.ts`);
  - tests: an envelope naming company B with A's import, and one naming another admin, write nothing (`test/import-consumer.test.ts`); the cross-tenant suite attacks `bulk_import_orders` and `get_import_status` (`tests/tenancy/cross-tenant.test.ts`). The code's report: "Tests  567 passed (567)".
- [ ] **Authority at run time: a test removes the user mid-import, and the remaining batches are refused.** Evidence found: `test/import-consumer.test.ts` removes the user after batch 1 (batch 2 refused, nothing written, import `refused`, not restarted when re-added) and demotes them to member (refused). The consumer reads `loadMembership` before every order.
- [ ] **Works in Claude.** Evidence found: `claude.png` (Sara, shared tier): import `7718eb3f…` started, then finished with 11 rows done and 7 failed with reasons.
- [ ] **Works in ChatGPT.** Evidence found: `chatgpt.png` and `chatgpt-status.png` (Omar, enterprise tier): import `509ead03…` confirmed, started, finished with 9 done and 7 failed, failures counted by kind.
- [ ] **Screenshots show an import started and its status, including failed rows, in both.** Evidence found: the three files above. Check you are happy that no private data shows (only demo `.example` customers and the two test companies).
- [ ] **NOTES.md starts with the live URL.** Evidence found: "Live server: https://learn-mcp-step-12.rehan-panaversity.workers.dev/mcp" (line 1).
- [ ] **Reflection.** Evidence found: three lines at the end of NOTES.md. Claude wrote them from what you said in the thread, in your style: read them and change anything that isn't how you would say it.
- [ ] **Tagged `step-12-done`.** Evidence missing: "not tagged yet".
- [ ] **Submitted through the form.** Can't tell from the files.

Then other leads:

- [ ] **The step-12 code commit message** is "coply prev stp file and implement and depl worker" (`65f1b2b`). Don't rewrite it; give the next commit a descriptive message, for example `step-12: test in Claude and ChatGPT, notes, screenshots and checker report`.
- [ ] **NOTES.md is still mostly Claude's wording** apart from "In my words" and the reflection. The decisions tables are long; skim them so you can defend each choice in your own words.
- [ ] **Test leftovers on the dev branches.** Each test run leaves a few `order_imports` and failed-row records (no orders) on `step-12-dev`, because the connector role can't delete. Harmless, and noted in NOTES.md.

## 3. Not checked

- Signing in on the live server (the checker never signs in): covered by your screenshots in both clients.
- The optional client checks: Omar asking for Sara's import ID (should get "no import"), a bad header in a client, and a member being refused in a client. The tests cover all three.

## 4. Your decisions

- [ ] **Practice questions:** take them before or after tagging (not graded), then replace "Practice: not done yet" with your answers line.
- [ ] **Commit, then tag `step-12-done` once on that commit, Push origin, and update the form** with step 12 and its live URL.
