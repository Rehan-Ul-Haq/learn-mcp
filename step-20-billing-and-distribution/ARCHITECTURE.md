# Architecture: the boundaries of this server

Coding agents write most changes here, and nobody reads every line. So this file fixes the few boundaries that keep one company's data away from another's, and `scripts/check-architecture.sh` fails any change that crosses one.

```bash
npm run check:architecture
```

## How a request travels

```text
Claude or ChatGPT
   │  POST /mcp with an access token
   ▼
src/index.ts        checks the token (src/auth) and works out who is calling (src/tenant)
   ▼
src/server.ts       registers the tools; every call is limited, audited and logged (src/security, src/observability)
   ▼
src/tools/          one file per tool or small group: checks the input, calls the business code, shapes the answer
   ▼
src/sales, dashboard, search, reports, imports, events, tasks, skills        the business code
   │
   ├─► src/db/tenant.ts                 forTenant(): one transaction, for one company ─► Neon
   ├─► src/tenant/                      settings and playbook, cached ─► KV
   └─► src/state/*-client.ts            one user's object, or one company's usage ─► Durable Object

widgets/            the screens. They run in the user's browser and get data only from tool results
```

Queue messages, Workflow runs and the hourly job enter below `src/server.ts`. They carry the company and user with them, and check both again before they touch data.

## The rules

### 1. One way into the database

- **1a.** Only `src/db/tenant.ts` opens a transaction or sets the company (`set_config`).
- **1b.** Only `src/db/` imports a database driver, types included.
- **1c.** Only `src/db/` connects to a database. Everything else calls `forTenant()`.

**Why:** row-level security shows the rows of whichever company the transaction names. If that is set in one place, from the verified token, there is one place to get right.

### 2. One way to name and open a store

- **2a.** Only `src/tenant/names.ts` builds KV keys and Durable Object names.
- **2b.** Only `src/tenant/` uses the KV store.
- **2c.** Only `src/state/user-state-client.ts` opens a user's Durable Object, and only `src/state/company-usage-client.ts` opens a company's.

**Why:** KV and Durable Objects have no row-level security. The name is the only thing between two companies, so nobody writes one by hand or skips the helper.

### 3. One reader for each secret

- **3a.** Only `src/auth/auth.ts` reads `BETTER_AUTH_SECRET`.
- **3b.** Only `src/security/confirm.ts` reads `REQUEST_STATE_KEY`.
- **3c.** Only `src/db/` reads a database connection, or reads `env` by a computed name (`env[name]`), which could be any secret.
- **3d.** Nothing in `src/` reads `process.env`, which would be a way round the others.
- **3e.** Only `src/billing/stripe.ts` reads the Stripe secrets (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`).

**Why:** a secret read in one file can't end up in a tool's answer or a log line by accident. A new secret needs a new line here, so somebody notices it.

### 4. Imports go one way

- **4a.** Only `src/server.ts` imports `src/tools/`. Tool files may import each other.
- **4b.** `widgets/` imports nothing from `src/` except `src/widgets/`.
- **4c.** `src/widgets/` imports no other `src/` folder.
- **4d.** `src/db/` imports only `src/tenant/` and `src/observability/`.

**Why:** 4a keeps background work from calling a tool and skipping the checks around it. 4b and 4c keep server code out of the user's browser. 4d keeps business logic out of the one folder that must stay easy to review.

### 5. The model never chooses the company

- **5.** No tool takes a company or user ID as input. `whoami` shows the user their own, in its answer only.

**Why:** the company comes from the verified token. An input for it would let a prompt ask for somebody else's data.

## What the check doesn't prove

It searches text, so it can't tell whether an allowed file does the right thing, and it can be fooled on purpose. The comment at the top of the script lists what it misses. These cover the rest:

| Question | Covered by |
| --- | --- |
| Does one company ever see another's data? | `tests/tenancy/`, `test/data-matrix.test.ts` |
| Does every tool refuse a company or user ID? | `test/tenant-context.test.ts`, which really sends one |
| Does every query name its company? | `test/query-check.test.ts`, and row-level security in the database |

## Changing a rule

1. The owner of this server decides, not an agent. An agent may propose a change and say why.
2. Change this file and the script together, in **a commit of their own**. Never change a rule and the code it governs in the same commit: that is how a boundary disappears without anyone noticing.
3. Then change the code.

If the check exits with **2**, no rule was broken: the check couldn't do its job, for example because a folder was renamed. Fix the script the same way, in its own commit.
