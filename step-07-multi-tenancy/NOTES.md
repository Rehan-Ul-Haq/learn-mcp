Live server: https://learn-mcp-step-07.sr-rehan.workers.dev/mcp
Route: FDE Hackathon
Hours: to do

# Step 07 notes: multi-tenancy

## What I built and how to run it

The step 6 sales server, now made for many companies. The reasons and the test results are in [TENANCY.md](TENANCY.md).

| Part | What it does |
| --- | --- |
| [src/tenant/context.ts](src/tenant/context.ts) | Works out the company, user, role and tier once for each request. The company comes only from the verified token |
| [src/db/router.ts](src/db/router.ts) | Opens the right database: the shared one for most companies, or an enterprise company's own |
| [src/db/tenant.ts](src/db/tenant.ts) | Runs every query in a transaction set to one company |
| [src/tenant/names.ts](src/tenant/names.ts) | Builds names that start with the company, for stored keys and background work |
| Company tools | `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member` |
| [tests/tenancy/](tests/tenancy/cross-tenant.test.ts) | Signs in as one company and tries to reach another. Every attempt must fail |

To run it:

```bash
cd step-07-multi-tenancy
npm install
cp .dev.vars.example .dev.vars               # then fill in my own dev values
npm run db:migrate:all                       # both dev databases: shared and retailer
npm run db:connector-password                # the Worker's role on the shared one
npm run db:connector-password -- HYPERDRIVE_RETAILER
npx wrangler d1 migrations apply AUTH_DB --local   # the local sign-in database
npm run dev                                  # http://localhost:8787/mcp
npm run typecheck
npm test                                     # the full suite, with the cross-tenant tests
```

For the live server:

```bash
npm run db:migrate:all:production            # both production databases
npm run db:seed:production -- <companyId>    # demo sales for a company on the shared one
npm run db:seed:production -- <companyId> HYPERDRIVE_RETAILER   # for the company with its own
npm run deploy
```

## Testing in Claude and ChatGPT

Two people in two companies: Sara in Claude, on the shared database, and Omar in ChatGPT, on the retailer's own.

| Test | Result |
| --- | --- |
| Sara asks for her latest orders | Only her company's orders, numbered `MS-…` ([claude.png](claude.png)) |
| Sara searches for `IT-26-0150`, one of Omar's | Not found, after checking all 18 of her orders ([claude.png](claude.png)) |
| Omar searches for `MS-26-0018`, one of Sara's | Not found, after checking all 150 of his orders ([chatgpt.png](chatgpt.png)) |
| Omar asks which company he is in, and for his latest orders | Omar's company, and only its orders, numbered `IT-…` ([chatgpt-2.png](chatgpt-2.png), with the email hidden) |
| Sara asks for her latest orders again, on 30 December 2026 | The same five `MS-…` orders ([claude-2.png](claude-2.png)) |

**A ChatGPT sign-in bug, fixed on 30 December 2026.** Omar's second sign-in failed with "Failed to fetch metadata document". The server keeps a copy of ChatGPT's details, and after five minutes it asks chatgpt.com if they have changed. The answer "not changed" (304) was refused as if it were a redirect. The server now accepts it ([cimd-fetch.ts](src/auth/cimd-fetch.ts)), and a test in [security.test.ts](test/security.test.ts) covers it.

## My decisions

### The problem

Stockroom has many small distributors and one large retailer. The distributors can share a database, but the retailer insists on its own. Running a second copy of the server for the retailer would mean deploying every fix twice.

So there is one server with two databases. A router ([src/db/router.ts](src/db/router.ts)) sends each company's queries to the right one, and the tools don't know which database they use. On the live server, Sara's company uses the shared database and Omar's uses the retailer's own.

### Why row-level security (RLS) is on for both databases

| Database | What RLS does there |
| --- | --- |
| Shared, for the distributors | Hides other companies' rows, even if a query forgets its company filter |
| The retailer's own | Acts as a backup. If a bug sends another company's request there, that request sees none of the retailer's rows |

**What I got wrong at first:** I thought RLS checks the company in the token. It never sees the token. It trusts the company our code sets in [src/db/tenant.ts](src/db/tenant.ts), so that company must only ever come from the verified token.

### Role-based security

RLS here is about companies, not roles. Three checks work together:

| Check | What it decides | Where |
| --- | --- | --- |
| Membership | Whether you can use this company's data at all | [src/tenant/context.ts](src/tenant/context.ts) |
| Role | What you can do there | In the tool, for example [list-company-members.ts](src/tools/list-company-members.ts) |
| RLS | Which company's rows the database shows | [0007_row_level_security.sql](db/migrations/0007_row_level_security.sql) |

Membership and role are read on every request, so a removed member or a demoted admin loses access on their next call.

**Today:** only admins can list, invite and remove people, or change the company's settings. Admins and members see the same sales data.

**If a client wants members to see less:** I would check permissions in the tools to limit features, and add a second, `RESTRICTIVE` RLS rule to limit rows. It must be `RESTRICTIVE` so that a row has to pass both rules, not just one.

## Practice

Practice: not done yet

## Reflection

- What I learned: I thought row-level security checks the company in the token. It doesn't. It trusts the company our code sets, so that company must only ever come from the token. I also learned that removing someone works on their next call, even if their token is still valid.
- What was hard, and how I got past it: I wanted to test with two people, but ChatGPT kept connecting as Sara and never asked me to sign in, the way Claude did. My browser was still signed in to Stockroom from connecting Claude. I connected Omar with a fresh sign-in, and we added a page that asks which account to use, so it doesn't happen again.
- What I will learn next on my own: How to let a member see less data than an admin in the same company, using permission checks in the tools and a second row-level security rule.
