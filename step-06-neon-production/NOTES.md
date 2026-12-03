**Live MCP URL:** https://learn-mcp-step-06.sr-rehan.workers.dev/mcp

# Step 06 notes: production data access on Neon

Step 5's server connected to Neon as the owner, opened a new connection for every call and could only read. This step puts Hyperdrive in front of Neon, gives the Worker a smaller database role, adds paging and a write tool, and makes Postgres itself keep companies apart.

## Submission checklist (my progress)

- [ ] Fork synced with the bootcamp repo
- [x] All step 6 code committed and pushed
- [x] No secrets committed: only `.dev.vars.example` is tracked
- [x] Deployed to my Cloudflare account, and `/mcp` answers 401 without a token
- [x] Row-level security is forced on every business table (all ten, checked on production), and the data matrix passes
- [ ] The data matrix caught each planted bug. **Partly:** every bug was caught, but two of the four versions by the other checks, not the matrix ([results](#planted-bugs))
- [x] Works in Claude (2026-12-03)
- [x] Works in ChatGPT (2026-12-03)
- [ ] Screenshots show paging **and creating an order** in both apps. **Partly:** [claude.png](claude.png) and [chatgpt.png](chatgpt.png) show paging, but not an order being created
- [x] NOTES.md starts with the live `/mcp` URL
- [ ] Reflection written (end of this file)
- [ ] Tagged `step-06-done` and pushed
- [ ] Form submitted, or my response updated

## Testing in Claude and ChatGPT

I signed in as the admin of my own company, with the demo sales copied into it.

| Test | Result |
| --- | --- |
| Page through Lahore Tikka House's orders, 5 at a time | Page 1 is the same in both apps (Rs 92,430), and page 2 carries on with no repeated orders |
| Create an order: 2 Canola Oil 5L and 3 Black Tea 950g | `SO-261203-MBJ4N`, Rs 11,570. It is the only order created so far, so only one app has been tested |
| Create an order for Roots Grammar School, a customer of another demo company | Refused, and nothing was saved |
| Check `pg_stat_activity` on the `step-06` branch | The `stockroom_app` connection is labelled `Cloudflare Hyperdrive` |

**Found while testing:** `whoami` returned the company ID only in its structured result, and Claude received only the text. The ID is now in both. `list_orders` already had its cursor in the text, so paging worked.

## How a request reaches the data

1. The Worker checks the token and gets the company from it.
2. `forTenant` ([src/db/tenant.ts](src/db/tenant.ts)) opens a transaction and sets the company with `set_config('app.tenant_id', $1, true)`.
3. The query goes through Hyperdrive to Neon as `stockroom_app`.
4. Postgres shows only the rows whose `org_id` matches that company. With no company set, it shows none.

### Branches and roles

| | Production | Development |
| --- | --- | --- |
| Neon branch | `step-06` | `step-06-dev` |
| Used by | The deployed Worker, through Hyperdrive | `npm run dev` and the tests |

| Role | Used for | Limits |
| --- | --- | --- |
| `neondb_owner` | Migrations and seeding | Bypasses row-level security, so the deployed Worker never has its password |
| `stockroom_app` | Every query the Worker runs | Reads business tables and inserts orders and order lines. It can't update, delete, truncate or change the schema, and has no `BYPASSRLS` |

### What pooling changes

Hyperdrive keeps connections to Neon open and shares them between requests, so a call doesn't pay for a new connection each time. The next request on a connection may belong to another company. Anything set for the whole session would carry over to it, so the company is set for **one transaction only** (the `true` in `set_config`), and the 5-second query timeout is a default on the role.

### Why query caching is off

Hyperdrive's cache matches a query by its SQL text and parameters. It doesn't see the company set by `set_config`. Two companies running the same SQL with the same parameters could share one cached answer, and row-level security wouldn't help, because Postgres is never asked. Caching is off, and every query also keeps its own `org_id = $1` filter.

## New tools

| Tool | What it does |
| --- | --- |
| `list_orders` | Filters by date, customer and product, up to 50 orders a page. The cursor holds the last order's date and number, so a new order doesn't shift later pages |
| `get_sales_summary` | Totals by month, product or customer, reusing step 5's queries |
| `create_order` | Saves an order and its lines in one transaction, or saves nothing. It copies today's list price into `unit_price`. The model can't set a price, an order number or a company |

## Proof that companies stay apart

Book lesson 19.12 needs three checks, because each one misses something:

| Check | What it looks at |
| --- | --- |
| [Role check](test/role-check.test.ts) | The database's own settings: roles, policies, and ways around the policies |
| [Data matrix](test/data-matrix.test.ts) | What each company can really see and write, for every table and tool |
| [Query check](test/query-check.test.ts) | The source code: every query filters by company, and every tool uses `forTenant` |

### Planted bugs

I planted each bug on `step-06-dev`, ran the checks, then removed it.

| Bug | Role check | Data matrix | Query check |
| --- | --- | --- | --- |
| `list_orders` with no company filter | passed | passed | **caught** |
| Policy with no `WITH CHECK` | **caught** | passed | passed |
| Policy with `WITH CHECK (true)` | **caught** | **caught** | passed |
| `get_sales_summary` outside `forTenant` | passed | **caught** | **caught** |

- **The missing filter passed the matrix** because row-level security still hid the other company's rows. Only reading the code shows that the second guard is gone.
- **The missing `WITH CHECK` passed the matrix** because Postgres then uses the `USING` rule for writes too, so nothing leaks. `WITH CHECK (true)` is the version that does leak.

**A real leak the matrix found:** `compare_designs` had two of one company's product names written into text that every company saw. The example is now made up.

## Deploy

- Migrations 0006 (the connector role) and 0007 (row-level security) are applied to both branches.
- Step 6 has its own auth database, `learn-mcp-step-06-auth`, and its own `BETTER_AUTH_SECRET`, uploaded with the first deploy. That is the Worker's only secret; the Neon password is stored in Hyperdrive.
- The full suite (282 tests) passed before the deploy. After the `whoami` fix, I reran the four affected test files (112 tests), and they passed.

```bash
npm run dev                                  # local server, on step-06-dev
npm test                                     # about 5 minutes, on step-06-dev
npm run db:migrate                           # migrate step-06-dev
npm run db:migrate:production                # migrate step-06
npm run db:seed:production -- <companyId>    # copy the demo sales into a company
npm run deploy
```

## Known limits

- **A repeated `create_order` call creates a second order.** The tool asks the model to confirm with the user first, but nothing enforces it until step 16.
- **Any member of a company can create orders**, not only admins.
- **"Today" is Pakistan time for every company**, until companies have their own settings.
- **Locally, the Worker can see the owner's connection string**, because `.dev.vars` holds it for the migration scripts. The code never reads it, and a test checks that.

## Reflection

- **What I learned:** Keeping companies apart needs more than one guard. When I removed the company filter from `list_orders`, the data matrix still passed, because row-level security hid the mistake. Only the check that reads the code caught it.
- **What was hard, and how I got past it:** In my first live test, Claude found no orders and said `whoami` had no company ID, although I could see the ID in the tool response. My new company had no data yet, and Claude was getting only the text part of the result. I loaded the demo sales and had the ID added to the text.
- **What I will learn next on my own:** How row-level security affects query speed, by running `EXPLAIN` on the `list_orders` query with and without the policy.
