Live server: https://learn-mcp-step-11.rehan-panaversity.workers.dev/mcp   (not deployed yet)
Route: [FILL: Semester edition / On my own / FDE Hackathon, keep one]
Hours: [FILL: in class ___ · at home ___ · total ___]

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
- **To clean up by hand:** the step 11 resources I first made on the old account (the D1 database, the KV namespace and one Hyperdrive config) are unused and I still have to delete them there. [FILL: date deleted]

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
| `npm run typecheck` | [FILL after the full run] | [FILL] |
| `test/user-state.test.ts` (names, draft, 24-hour alarm) | [FILL after the full run] | [FILL] |
| `test/draft-order.test.ts` (five tools, annotations, submit, a fix with remove_from_draft, two submits at once) | [FILL after the full run] | [FILL] |
| `test/rate-limit.test.ts` (20 of 25 at once, sliding window, limit before the 403) | [FILL after the full run] | [FILL] |
| `tests/tenancy/cross-tenant.test.ts` (with the draft tools) | [FILL after the full run] | [FILL] |
| `npm test`, whole suite | [FILL after the full run] | [FILL] |
| Live: `/mcp` without a token | [FILL after deploy] | [FILL] |
| Claude: draft over several messages, submitted, rate-limit error | [FILL] (`claude.png`) | [FILL] |
| ChatGPT: the same | [FILL] (`chatgpt.png`) | [FILL] |

Screenshots: [FILL: commit claude.png and chatgpt.png showing a draft built over several messages and submitted, plus the rate-limit error, in each client]

## Practice

Practice: [FILL: your 15 answers, before opening the key]

## Reflection

<!-- Write these three lines yourself, in your own words. -->
- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
