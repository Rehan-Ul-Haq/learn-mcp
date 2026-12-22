Live server: https://learn-mcp-step-11.rehan-panaversity.workers.dev/mcp
Route: FDE Hackathon
Hours: total 2.5
Defence video: not done (step 11 isn't a milestone)

# Step 11 notes: Durable Objects

## What I built and how to run it

In this step my server got a memory for each signed-in user. A new Durable Object class, `UserState`, holds one user's draft order and their count of recent write calls. The user can now build an order over several messages (set the customer, add a few products, look at it, add more) and submit it when it's right. Every write tool is also limited to 20 calls a minute per user, and a draft nobody touches for 24 hours is thrown away by an alarm.

### What I built

| Part | What it does |
| --- | --- |
| `src/state/user-state.ts` | The `UserState` Durable Object, with SQLite storage: a `draft` row, `draft_lines`, and `write_calls` for the rate limit. Methods: `addToDraft`, `viewDraft`, `clearDraft`, `clearDraftIf(version)`, `beginSubmit`, `finishSubmit`, `takeWriteToken`, and `alarm()` |
| `src/state/user-state-client.ts` | `userState(ctx)`, the only way the server reaches an object. It names it with step 7's `tenantObjectName` (`org:<orgId>:user:<userId>`) from the verified tenant context |
| `src/state/draft.ts` | One Zod schema for a draft change, with the same limits as `create_order`, so any draft that fits can be submitted |
| `src/state/rate-limit.ts` | `checkWriteLimit(ctx)` and the recoverable "rate limit reached, try again in N seconds" result |
| `src/tools/draft-order.ts` | Five new tools: `add_to_draft`, `view_draft`, `remove_from_draft`, `clear_draft`, `submit_draft` |
| `src/sales/place-order.ts` | `placeOrder`, the checks and the transaction that `create_order` had, moved out so `submit_draft` uses exactly the same code |
| `cloudflare.config.ts` | The `USER_STATE` binding and `exports.UserState = exports.durableObject({ storage: "sqlite" })` |
| Every write tool | Now starts with `checkWriteLimit(ctx)`: `create_order`, `update_company_settings`, `update_company_playbook`, `add_policy_document`, the two member tools and the three draft write tools |

### How to run it

```bash
cd step-11-durable-objects
npm install
npm run dev                 # local server on http://localhost:5173 (needs .dev.vars)
npm test                    # tests in the Workers runtime, against my step-11-dev branches
npm run typecheck
npm run deploy              # learn-mcp-step-11 on Cloudflare (second account)
npm run db:migrate:all      # Neon migrations on every company database (:production for the live ones)
```

## Step 11 setup (prompt 1)

- **Copied from step 10:** source and config only, with the step number changed to 11 everywhere (Worker name, server name, `BETTER_AUTH_URL`).
- **My own resources:** Worker `learn-mcp-step-11`, D1 `learn-mcp-step-11-auth` (auth migrations applied, local then remote), KV `learn-mcp-step-11-settings`, Hyperdrive `learn-mcp-step-11` and `learn-mcp-step-11-retailer` (both as the connector role `stockroom_app`, query caching off) and a new `BETTER_AUTH_SECRET`. Nothing is shared with step 10.
- **Neon:** branches `step-11` and `step-11-dev` in both the shared project and the retailer project, each made from step 10's branch, so migrations 0001 to 0011 were already there. Step 11 adds no Neon migration: drafts and counts live in the Durable Object, not in Neon.
- **A second Cloudflare account:** my first account hit the free plan's limit of 10 Hyperdrive configs (error 2019). No earlier step had been graded yet, so I couldn't delete an earlier step's configs. From step 11 on I deploy to a second free Cloudflare account: a `cf` auth profile called `second-account`, bound to this folder, with the workers.dev subdomain `rehan-panaversity`. That is why the live URL is different from step 10's.
- **To clean up by hand:** the step 11 resources I first made on the old account (the D1 database, the KV namespace and one Hyperdrive config) are unused and I still have to delete them there.
- **Deploy (2026-12-21):** the first deploy created the `UserState` Durable Object class ("Durable Object exports reconciliation: Created: UserState") and used `--secrets-file` with a newly generated `BETTER_AUTH_SECRET`; the file was deleted straight after. Version `3233d509`. Without a token, `/mcp` answers 401 with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`, and a made-up token gets 401 too.
- **Seeding (2026-12-21):** step 11's sign-in database is new, so Sara's and Omar's companies got new IDs when they signed up. Sara's company got the demo Indus Traders sales on the shared database with `npm run db:seed:production` (150 orders). Omar's company is the enterprise company again: I moved step 10 Omar's data on the retailer branch to his new company ID (copy with the same row IDs, then delete the old rows) in one transaction that committed only after every table's count matched (18 orders, 40 order lines, 3 policy documents, 15 passages, the playbook), then added his `tenants` row (`enterprise`, `HYPERDRIVE_RETAILER`). The seed script copies products but not their search embeddings, so Claude reported "the catalog search isn't set up"; `npm run embed:production` then loaded Sara's three Indus policy documents (15 passages) and embedded her 19 product descriptions with bge-m3.
- **A ChatGPT sign-in bug, fixed (2026-12-21):** ChatGPT failed with `invalid_client`, "Failed to fetch metadata document (network error or redirect blocked)". ChatGPT's client ID is a metadata document at `https://chatgpt.com/oauth/client.json`, which sends an `ETag`. The first sign-in worked; every refresh after it asks "has it changed?" and gets `304 Not Modified`, and `src/auth/cimd-fetch.ts` refused every 3xx as a redirect. Claude's document has no `ETag`, so Claude never hit it. The fetcher now lets 304 through (it isn't a redirect), with a test in `test/security.test.ts`. Redeployed as version `3fc78d39`; the same request that failed now goes on to the sign-in page. The bug has been in the fetcher since step 7.

## The plan (prompt 2)

- `/mcp` stays stateless: `createMcpHandler` with a fresh `McpServer` on every request, exactly as before. Nothing is kept in the Worker's memory.
- `UserState` holds application state keyed by the verified user (`org:<orgId>:user:<userId>`). That is different from the old `McpAgent` pattern, where each MCP session got its own Durable Object. My draft follows the person, not the connection: the same user sees the same draft from Claude, ChatGPT or a new chat.

## Why the object's name comes from the verified IDs, never from tool input

Cloudflare gives every name its own object and its own storage, so the name is the only thing separating one user's draft and rate limit from another's. The name is built only from the company and user in the verified token, after the membership is re-checked in D1. If a tool took a company or user ID, the model (or text injected into the chat) could pick someone else's name and read or change their draft, or use up their rate limit. So no tool has a company or user field, and the company comes first in the name, so the same user ID in two companies gets two different objects. `tenantObjectName` also refuses IDs that contain `:`, so one ID can't reach into another name.

## My decisions

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| How the binding is written | `bindings.durableObject({ worker: "learn-mcp-step-11", exportName: "UserState" })`, with one cast to `DurableObjectNamespace<UserState>` in `user-state-client.ts` | It works and keeps the class in the same Worker. Naming the Worker means the binding's type doesn't know the class's methods, so one cast gives them back, in the only file that reads the binding | Passing the class from `exports` in `cloudflare:workers`, which the `cf` config docs suggest for a Worker's own exports |
| Storage backend | SQLite (`exports.durableObject({ storage: "sqlite" })`) | The only backend on the Workers Free plan, and the one Cloudflare recommends for new classes. Tables with `CHECK`s and transactions fit a draft well | The key-value storage API |
| What the object may call | Only its own storage: no Neon, no `fetch()` | A storage read and the write after it, with no `await` between them, can't be interrupted by another request. An outside call would open a gap | Saving the order from inside the object |
| Rate limit | An exact sliding window: the times of the last minute's allowed calls are kept, a call passes if there are fewer than 20 | It's exact and per user, and it says precisely when the next slot frees up | Cloudflare's rate-limiting binding, which is approximate and counted per location |
| Where the limit is checked | First in every write tool, before the admin check | A refused call changes nothing. Refused calls still count, so a script can't hammer an admin tool for free. Side effect: a member who is already at the limit sees the rate-limit message instead of the 403 | Checking it after the role check |
| Which account a deploy goes to | `accountId` of my second account in `cloudflare.config.ts` | A deploy from any other account fails, so step 11 can't land on the first account next to the steps waiting to be graded | Relying only on the folder's `cf auth` profile |
| Two submits at once | A submit lock: `beginSubmit` marks the draft, `finishSubmit` removes the mark; it expires by itself after 60 seconds | A client running calls in parallel, or a retry, could otherwise save the same draft as two orders. The expiry covers a request that dies mid-save | No lock |
| Clearing after a submit | Check-and-set: `clearDraftIf(version)` clears only the version that was saved | The order is saved in Neon, outside the object, so the user could add to the draft meanwhile. Those additions are kept | Clearing whatever is there |
| Order logic | `placeOrder`, shared by `create_order` and `submit_draft` | An order from a draft is checked exactly as carefully as one made in one call; no second copy to drift | A copy of the checks in `submit_draft` |
| When the draft is emptied | Only after Neon has committed the order | If the save fails, the draft is kept as it was and the user can fix it | Clearing first, then saving |
| If clearing fails after the save | Report success, with a warning that the draft wasn't emptied | The order really exists. An error would make the model submit again and create a second order | Returning an error |
| 24-hour clean-up | An alarm, set again on every change, that checks the draft's own `updated_at` and is safe to run twice | An object has one alarm, so each change pushes it back. Cloudflare may fire an alarm late or more than once, so the draft's own clock decides | A cron job over all users |
| Annotations | `add_to_draft`: not read-only, not destructive, not idempotent. `view_draft`: read-only. `clear_draft`: destructive and idempotent. `submit_draft`: not destructive (the draft becomes the order), not idempotent. All `openWorldHint: false` | The reasons are in the code comments next to each tool | Marking `submit_draft` destructive because it empties the draft |
| Changing a line | A fifth tool, `remove_from_draft`, takes products out by name; to change a quantity, remove it and add it again | Without it, one wrong product meant clearing the whole draft and starting again | Only `clear_draft`; a separate `update_draft_line` tool |

## What happens to the object when no requests arrive

- After a short idle time Cloudflare evicts the object from memory. That's why nothing is kept in class fields.
- Its SQLite storage stays. The next request, from any client, starts the object again and finds the same draft.
- If a draft was changed, its alarm still fires 24 hours after the last change, even with no request. That wakes the object, which empties the draft if nobody touched it, and goes back to sleep.
- Once the draft is empty, no new alarm is set, so an idle user's object costs nothing more.

## Tenant isolation

- Every object is named `org:<orgId>:user:<userId>` by `userState(ctx)`, from the verified token only. No tool takes a company or user ID.
- `test/user-state.test.ts`: two users with the same user ID in different companies never share an object; two users in one company get two objects; the same user reaches the same object every time.
- `test/rate-limit.test.ts`: separate counts for two users and for the same user ID in two companies.
- `test/draft-order.test.ts`: one member never sees another member's draft.
- `tests/tenancy/cross-tenant.test.ts`: the five draft tools are added to the attacks. The attacker fills their own draft with the victim's customer and product; the tools can only reach the attacker's own object, nothing of the victim's comes back, and `submit_draft` must fail because neither name exists in the attacker's company.

## Tests

| Check | Result | Date |
| --- | --- | --- |
| `npm run typecheck` | Passes | 2026-12-21 |
| `test/user-state.test.ts` (names, draft, 24-hour alarm) | Passes, in the whole-suite run below | 2026-12-21 |
| `test/draft-order.test.ts` (five tools, annotations, submit, a fix with remove_from_draft, two submits at once) | Passes, in the whole-suite run below | 2026-12-21 |
| `test/rate-limit.test.ts` (20 of 25 at once, sliding window, limit before the 403) | Passes, in the whole-suite run below | 2026-12-21 |
| `tests/tenancy/cross-tenant.test.ts` (with the draft tools) | Passes, in the whole-suite run below | 2026-12-21 |
| `npm test`, whole suite | **507 of 507 passed**, 31 of 31 files (495 s), after the ChatGPT fix and its test (506 of 506 before it, run by the work-checker with `--run`) | 2026-12-21 |
| Live: `/mcp` without a token | 401 with `resource_metadata`; a made-up token also 401 | 2026-12-21 |
| Claude: draft over several messages, submitted, rate-limit error | Works: order `SO-261222-RJNPF`, limit hit after 19 calls (`claude.png`, `claude-rate-limit.png`) | 2026-12-22 |
| ChatGPT: the same | Works: order `SO-261222-MVJQD`, limit hit at call 20 (`chatgpt.png`, `chatgpt-submit.png`, `chatgpt-rate-limit.png`) | 2026-12-22 |

Screenshots, in this folder:

| File | What it shows |
| --- | --- |
| `claude.png` | Claude, signed in as Sara: a draft for Karachi Biryani Centre built over several messages (the rice merges from 4 + 3 into 7), Black Tea added and then taken out with `remove_from_draft`, and the same draft shown in a new chat |
| `claude-rate-limit.png` | Claude: 25 separate `add_to_draft` calls; 19 go through, then "Rate limit reached: at most 20 changes per user every 60 seconds. Nothing was saved. Try again in 18 seconds." with the wait counting down (18, 17, 16 …). The submit just before it, order `SO-261222-RJNPF`, used one of the 20. Then `clear_draft` empties the test draft and leaves the order alone |
| `chatgpt.png` | ChatGPT, signed in as Omar (the enterprise company): a draft for Roots Grammar School built over several messages (A4 paper merges from 10 + 5 into 15), Staplers added and then taken out with `remove_from_draft` |
| `chatgpt-rate-limit.png` | ChatGPT: 19 `add_to_draft` calls go through and the 20th gets the rate-limit error. ChatGPT asked me to confirm before `clear_draft` (it is marked destructive), and that clear, sent within the same minute, was refused by the limit too |
| `chatgpt-submit.png` | ChatGPT: the finished draft shown with "Ready to submit" and ChatGPT's own "Confirm & place order" button, then `submit_draft` saves order `SO-261222-MVJQD` for Roots Grammar School (27 units, Rs 34,900, at each product's list price) and reports "Draft status: Cleared" |


## Practice

Practice: not done

## Reflection

- What I learned: how to keep per-user state in a Cloudflare Durable Object, one object per user in each company, named from the verified token. I learned how a rate limit works and built one in the Durable Object: at most 20 changes a minute, counted exactly, even when calls arrive at the same time.
- What was hard, and how I got past it: ChatGPT stopped signing in with "Failed to fetch metadata document", while Claude worked on the same server. The first ChatGPT sign-in worked; after that the server asks chatgpt.com if its document has changed, chatgpt.com answers 304 Not Modified, and our fetcher treated every 3xx answer as a redirect and refused it. Claude's document never gets a 304, so Claude never hit it. I found it by reproducing the error on the live server and checking what chatgpt.com answers, then let 304 through, added a test and redeployed.
- What I will learn next on my own: Cloudflare Queues, for background work like bulk imports (step 12).
