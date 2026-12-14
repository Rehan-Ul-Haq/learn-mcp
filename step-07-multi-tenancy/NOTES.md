**Live MCP URL:** https://learn-mcp-step-07.sr-rehan.workers.dev/mcp

# Step 07 notes: multi-tenancy

## Reflection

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

### What I take away

- **What I learned:** I thought row-level security checks the company in the token. It doesn't. It trusts the company our code sets, so that company must only ever come from the token. I also learned that removing someone works on their next call, even if their token is still valid.
- **What was hard, and how I got past it:** I wanted to test with two people, but ChatGPT kept connecting as Sara and never asked me to sign in, the way Claude did. My browser was still signed in to Stockroom from connecting Claude. I connected Omar with a fresh sign-in, and we added a page that asks which account to use, so it doesn't happen again.
- **What I will learn next on my own:** How to let a member see less data than an admin in the same company, using permission checks in the tools and a second row-level security rule.
