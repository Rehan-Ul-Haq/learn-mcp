# Tenancy: how Stockroom keeps companies apart

**Decision:** most companies share one Neon database, kept apart by row-level security (RLS). An enterprise company gets its own Neon database. One server handles both.

**Result:** on 14 December 2026, every cross-tenant attempt failed, in both directions ([results](#results)).

## The three options

| | Shared tables + RLS | A schema per company | A database or Neon project per company |
| --- | --- | --- | --- |
| **Isolation** | Postgres hides other companies' rows, even if a query forgets its filter. Our code must set the right company | Depends on using the right schema | Strongest. Depends on opening the right database |
| **Cost per extra company** | A few rows | A set of tables | A database and a Hyperdrive config (10 per Cloudflare account on the free plan, 100 on paid) |
| **Migrations** | Run once | Run once per company | Run once per company |
| **Noisy neighbours** | A busy company can slow the others | Same | None, if each has its own project |
| **Backups** | A restore rewinds everyone. To recover one company, restore to a new branch and copy its rows | Same, but one schema can be exported alone | Each company is restored alone |
| **Compliance** | One region and one set of rules for everyone | Same | Each company can have its own region and backup schedule |

## Why we chose this

- **Shared tables for most companies.** Stockroom's customers are many and small. This costs least and needs one migration run.
- **A dedicated database for the enterprise tier.** It has its own Neon project, because databases in one project can share compute and restores. A company moves here only for a written reason: its contract, data location, size or backup needs.
- **No schema per company.** Neon advises against it for most SaaS products: it adds risk without saving cost or work.
- **RLS stays on in the dedicated database.** It is the backup if the router ever opens the wrong one.

Neon's own guide prefers a project per customer for everyone. We follow the book instead and start with shared tables.

## How it works

1. The company comes only from the verified token. Membership and role are read from D1 on every request ([context.ts](src/tenant/context.ts)).
2. The `tenants` table in D1 names each company's database. A company with no row is on the shared tier.
3. The router ([router.ts](src/db/router.ts)) opens that database. An unknown name is refused and never falls back to the shared one.
4. Every query runs in a transaction set to one company ([tenant.ts](src/db/tenant.ts)), and RLS hides everything else.

Tools don't know which tier they are on, and `npm run db:migrate:all` updates every database.

## Results

[tests/tenancy/](tests/tenancy/cross-tenant.test.ts) signs in as one company and tries to reach another. It uses a shared-tier company and a dedicated-tier company, and attacks in both directions.

| Attempt | Shared → dedicated | Dedicated → shared | What stopped it |
| --- | --- | --- | --- |
| All 13 tools, naming the other company's customers, products, orders and people | Failed | Failed | Company from the token, company filter and RLS |
| A guessed order ID, in either database | Failed | Failed | RLS |
| A query with no `WHERE` clause, on 7 tables in either database | Failed | Failed | RLS |
| Writing an order into the other company | Failed | Failed | RLS (`WITH CHECK`) |
| The other company's settings and their copy in KV | Failed | Failed | Keys start with the company |
| Guessed note and order URIs, and a guessed prompt | Failed | Failed | The server has no resources or prompts |
| Switching to a company you don't belong to | Failed | Failed | Membership check |
| Access after removal, with a token that is still valid | Failed | Failed | Membership read on every request |

`npm test` runs this suite with all the others: 354 of 354 tests passed on 14 December 2026.

### Can the suite fail?

We planted four bugs, one at a time, and removed each afterwards. The suite failed every time.

| Planted bug | Caught by |
| --- | --- |
| One settings cache key for every company | The settings test |
| Membership in any company counts | The removal test |
| Every transaction set to the same company | The suite's setup: the retailer's own data is missing |
| The router always picks the shared database | The suite's setup, for the same reason |

## Known limits

- The suite runs on the development databases. On the deployed server, we checked by hand that Sara (shared tier, in Claude) and Omar (dedicated tier, in ChatGPT) can't find each other's orders.
- **Invited people's emails aren't verified.** The server sends no email, so `invite_member` gives the admin a private link to pass on. Accepting needs that link and an account with the invited email address, but the server doesn't check that the person owns the address. Anyone who gets the link could create that account and join, so admins must send it only to the right person. The link works once and expires after 48 hours.
- RLS trusts the company our code sets. Any change to `forTenant`, or a tool input that could choose a company, needs a careful review.
- Adding a resource or prompt makes the suite fail until it is tested here too.
