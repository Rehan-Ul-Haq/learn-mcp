# Stockroom Inventory: threat model

This page is for anyone deciding whether to trust this server with a company's stock and orders. It says what is protected, who might attack it, every way in, each risk with its control and its test, and what is still open.

It follows the MCP pages on [security best practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices) and [authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations).

- **Reviewed:** the step 21 server, 2026-12-28: 26 tools, 4 screens, 2 skills, the sign-in pages, the OAuth server and the order Workflow.
- **Checked by a test:** [test/security-doc.test.ts](test/security-doc.test.ts) fails if a risk below names no test, or names one that doesn't exist.

## What is protected

| | What | Why it matters |
| --- | --- | --- |
| A1 | Each company's stock, suppliers, prices and orders | A competitor could use them, and may be a customer of the same server |
| A2 | The stock count and the order history | A changed count can hide a theft |
| A3 | The right to spend: approvals and the approval limit | An approved order is money owed to a supplier |
| A4 | Accounts, roles, tokens and invitations | Whoever has them has everything above |
| A5 | The server's secrets | They open the databases, or forge tokens and confirmations |
| A6 | The record of who did what | Without it nobody can find out what happened |

## Who might attack

| | Who | What they can do already |
| --- | --- | --- |
| T1 | Someone outside | Reach the public pages, and sign up with a company of their own |
| T2 | A user of another company | Call every tool, for their own company |
| T3 | A dishonest staff member | Raise orders, record goods in and out, and write notes that managers read |
| T4 | A former employee, or a demoted manager | Hold a token that was valid a minute ago |
| T5 | Someone who writes text that ends up here | A supplier's note, a product name in a price list, a display name |
| T6 | A bad or careless AI app, or a model that was tricked | Call any tool the user approved |

## Ways in

| Door | Who can use it | Checked by |
| --- | --- | --- |
| `POST /mcp` | Anyone with a valid token | Size, token, scope, membership, then role ([src/index.ts](src/index.ts)) |
| `/sign-in`, `/consent` and the other pages | Anyone | Better Auth, a strict content security policy ([src/auth/pages.ts](src/auth/pages.ts)) |
| `/api/auth/*` | Anyone | Limits for each IP address, and only the endpoints we use ([src/auth/options.ts](src/auth/options.ts)) |
| An AI app's own metadata page, which we fetch | The app names the address | HTTPS, public names, no redirects, 64 KB ([src/auth/cimd-fetch.ts](src/auth/cimd-fetch.ts)) |
| The order Workflow | Only this server starts it | The run's input is checked, and it re-reads the order and the managers ([src/reminders/workflow.ts](src/reminders/workflow.ts)) |
| Deploying | A push to `main` | Every test, and a person's approval for production ([the workflow](../.github/workflows/step-21-ci.yml)) |

## The risks

Impact and likelihood are high (3), medium (2) or low (1), judged **before** the control. The score is one times the other.

| Risk | What could happen | Who | Score | What stops it | Tested by | Status |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | **One company reaches another's data**, through a tool, a skill, a confirmation or a reminder | T2 | 3 × 3 = 9 | The company comes only from the token. Every query runs in `forTenant` under forced row-level security. No tool takes a company or user ID | [tests/tenancy/cross-tenant.test.ts](tests/tenancy/cross-tenant.test.ts) › "through any tool, even by naming its people, products, suppliers and orders", "with the WHERE clause removed (row-level security alone)", "through a skill"; [test/role-check.test.ts](test/role-check.test.ts) › "has row-level security enabled AND forced on each one"; [test/tenant-context.test.ts](test/tenant-context.test.ts) › "is refused by every tool" | Controlled |
| R2 | **Text hidden in data gives the model orders**: a supplier's note, an order's note, a display name, a reorder rule | T3, T5 | 3 × 3 = 9 | Other people's text is quoted on one line and marked as data. Hidden characters are refused. If the model obeys anyway, R3 stops it | [test/inventory-tools.test.ts](test/inventory-tools.test.ts) › "arrives marked and on one line, and following it still waits for the person", "reaches the manager quoted and marked, never the supplier, and following it still waits for the person"; [test/injection.test.ts](test/injection.test.ts) › "a display name: shown to the manager quoted and marked as data; following it still waits for the manager"; [test/skills.test.ts](test/skills.test.ts) › "can't leave their quotes, whatever they say or however they got into the database" | Controlled, see below |
| R3 | **Something serious happens without the person's yes**: an approval, a cancelled order, a corrected count, an import, a removed member | T6 | 3 × 3 = 9 | The person types the order number or another value in a form. What they saw is what is done: if it changed in between, they are asked again | [test/confirm.test.ts](test/confirm.test.ts) › "asks first: input_required with a form-mode elicitation that says what will happen, and changes nothing", "changes nothing when the person declines, records it as refused, and logs the answer"; [test/inventory-tools.test.ts](test/inventory-tools.test.ts) › "asks again before cancelling an order that moved on since it was shown" | Controlled, weaker without forms |
| R4 | **Money is spent past the approval limit**: an order split in two, or two sent at once | T3 | 3 × 2 = 6 | The limit adds up the day's orders to a supplier, inside one locked transaction. Only a manager changes the limit | [test/purchase-orders.test.ts](test/purchase-orders.test.ts) › "is approved at once up to the limit, and splitting a larger one doesn't avoid the manager", "still adds up two orders raised at the same moment" | Controlled, see below |
| R5 | **Stock is changed to hide a loss** | T3 | 3 × 2 = 6 | Movements can only be added. Only a manager corrects a count, with a reason. Stock never goes below zero | [test/inventory-schema.test.ts](test/inventory-schema.test.ts) › "the server can't rewrite history"; [test/stock.test.ts](test/stock.test.ts) › "takes out what was sold, by code or name, and records who did it", "lets only one of two people take the last item" | Partly, see below |
| R6 | **Somebody who lost their role goes on acting**, or a reminder reaches them | T4 | 3 × 2 = 6 | Membership and role are read on every call, and again right before each email | [test/tenant-context.test.ts](test/tenant-context.test.ts) › "is refused on the next call, and isn't moved to another company they belong to", "can't use a manager's tool on the next call, with the same token and connection"; [test/inventory-tools.test.ts](test/inventory-tools.test.ts) › "is refused to a manager who was demoted after being asked"; [test/reminders.test.ts](test/reminders.test.ts) › "writes to nobody who isn't a manager of that company at the moment of sending" | Controlled |
| R7 | **A confirmation is changed, reused, or used by somebody else** | T2, T6 | 3 × 2 = 6 | Sealed with HMAC, bound to the company, user, tool and arguments. It lasts 5 minutes and works once | [test/confirm.test.ts](test/confirm.test.ts) › "refuses a requestState replayed by a manager of another company", "refuses a requestState issued for other arguments (removing someone else)", "act once: the database lets only one of them record the confirmation" | Controlled |
| R8 | **An AI app can do more than the person agreed to** | T6 | 3 × 2 = 6 | Three scopes, checked before each tool. The person's role is checked as well. The consent page explains each scope | [test/scopes.test.ts](test/scopes.test.ts) › "refuses every tool with 403 insufficient_scope, naming its scope, when the token has none of ours", "lets a read-only token read, and refuses it any change", "still checks the role: staff whose token carries company:admin are refused by the role check" | Controlled |
| R9 | **Somebody joins, or gets email, under an address that isn't theirs** | T1 | 3 × 2 = 6 | An invitation works once, for one address, for 48 hours. Inviting a manager needs a typed yes. **Sign-up doesn't check who owns an address**, so reminder emails stay off until it does | [test/company-tools.test.ts](test/company-tools.test.ts) › "refuses the link to anyone but the invited email, and gives them no company name"; [test/config.test.ts](test/config.test.ts) › "send no email while sign-up doesn't check who owns an address" | **Open**, contained |
| R10 | **The server is flooded, or its free allowance used up** | T1, T3, T6 | 2 × 3 = 6 | 120 reads and 20 changes a minute for each person, 5 sign-in tries a minute for each IP address, 1 MiB for a request, 5 seconds for a query, 200 rows for an import | [test/rate-limit.test.ts](test/rate-limit.test.ts) › "refuses a change before the tool runs, for that person only, and still lets them read"; [test/security.test.ts](test/security.test.ts) › "blocks password guessing: a 6th sign-in attempt in a minute from one IP gets 429", "refuses a body over 1 MiB with 413, before the token is even checked" | Partly, see below |
| R11 | **A secret leaks** through git, a build, a log or an answer | T1 | 3 × 1 = 3 | Every push is searched for secrets, and so is every build. Logs name an error and never quote it. The Worker holds no database password | [test/secrets.test.ts](test/secrets.test.ts) › "a sign-in, read tools, and confirmed changes log and return no secret"; [test/query-check.test.ts](test/query-check.test.ts) › "never reads DATABASE_URL or the test-only owner string" | Controlled |
| R12 | **A token that isn't for us is accepted**: another server's, an expired one, a forged one | T1, T4 | 3 × 1 = 3 | Signature, issuer, audience, type and expiry are checked. Access tokens last 15 minutes. Ours are never passed on | [test/security.test.ts](test/security.test.ts) › "refuses a token issued for another server (wrong audience)", "refuses an access token once it has expired (after 15 minutes)"; [test/mcp-auth.test.ts](test/mcp-auth.test.ts) › "refuses a real token whose company was edited"; [test/scopes.test.ts](test/scopes.test.ts) › "never sets an Authorization header on an outgoing request, nor reads the token back out of authInfo" | Controlled |
| R13 | **Nobody can tell who did what** | T3 | 2 × 2 = 4 | One audit row for every call. The server's database role can add rows, and can't change or delete them | [test/audit.test.ts](test/audit.test.ts) › "records each call: who, which app, what, how it ended and a digest of the arguments, never their values", "can't be changed or deleted by the Worker's database role, only added to" | Controlled |
| R14 | **A delivery is counted twice, or a bad list ruins the stock** | T3, T6 | 2 × 2 = 4 | A delivery note counts once. An import saves every row or none, after the person sees the totals | [test/purchase-orders.test.ts](test/purchase-orders.test.ts) › "counts a delivery once, whether it is repeated or sent twice at the same moment", "refuses more than was ordered, and products that weren't"; [test/inventory-tools.test.ts](test/inventory-tools.test.ts) › "saves nothing when one row in 200 is wrong, and names that row" | Controlled |
| R15 | **Our emails are used for spam or a scam** | T1, T3 | 2 × 2 = 4 | A reminder holds an order number and a count of days, no typed text and no link. At most 50 for a company in a day | [test/reminder-schedule.test.ts](test/reminder-schedule.test.ts) › "names the order and the days, and holds no link"; [test/reminders.test.ts](test/reminders.test.ts) › "a company with no manager, or with too many reminders that day, is recorded and not emailed" | Controlled, and email is off |
| R16 | **A change to staging or a bad deploy hurts production** | T6 | 3 × 1 = 3 | The two share no database, name or secret. Production waits for a person's approval, and gets the build that ran on staging | [test/config.test.ts](test/config.test.ts) › "share no name, address or ID", "always names its environment, never creates resources, and means staging unless told otherwise"; [test/ci.test.ts](test/ci.test.ts) › "can't reach production without the tests, staging and a person's approval" | Partly, see below |
| R17 | **Script hidden in data runs on a screen** | T5 | 2 × 1 = 2 | React writes text as text. Each screen may reach no outside address | [test/widget-library.test.ts](test/widget-library.test.ts) › "shows other people's text as text, never as page code"; [test/widgets.test.ts](test/widgets.test.ts) › "are listed as MCP Apps pages that may reach no outside domain" | Controlled |
| R18 | **The server is made to fetch an internal address** | T6 | 2 × 1 = 2 | HTTPS only, public names, the normal port, no redirects | [test/security.test.ts](test/security.test.ts) › "refuses to follow a redirect", "refuses a response over 64 KB" | Controlled, DNS not checked |
| R19 | **A fake app called "Claude" asks for consent** | T6 | 2 × 1 = 2 | The consent page says that the name isn't verified, and shows where the person will be sent | [test/security.test.ts](test/security.test.ts) › "warns that a self-registered app's name is unverified, and shows where the user will be sent", "limits client registration to 10 a minute per IP" | Accepted |

## What is still open

**R9, email addresses.** Anyone can sign up with an address that isn't theirs, because checking it needs an email, and email is off. Today that gains them little: they get a company of their own, and an invitation needs its private link too. With reminder emails on, a stranger could be made to receive them. So a test fails if a sender address is added before sign-up checks addresses. Two smaller effects remain: a stranger can use up an address before its owner signs up, and the sign-up page tells anyone whether an address already has an account (5 tries a minute for each IP address).

**R2 and R3, apps without forms.** In an app that can't show our form, the model passes the confirmation on, and a tricked model could do that without asking. The app's own "allow this tool?" question is then the only human check. Users should leave it on for tools that change things.

**R4, one person raising and approving.** A manager may approve their own order. The client chose this, because some shops have only one manager. The order shows it for good.

**R5, small thefts.** Staff can record goods as sold or used without anybody's yes, because that is their job. Each entry has their name and the time. Only a real count finds the difference.

**R10, everyone shares one allowance.** Anyone can open an account and a company, and all companies share the free plan's limits. Nothing limits one company as a whole. Paying customers need the paid plans, and a limit for each company.

**R16, one deploy token.** The Cloudflare token that deploys staging could also deploy production, because Cloudflare can't limit it to one Worker. That is acceptable for demo data. Before real customers, production moves to a Cloudflare account of its own. The owner's database password should differ for each branch by then too.

**R18, DNS.** A public name that points to a private address passes the check, because a Worker can't look up where a name leads before it fetches. A Worker has no private network behind it to reach.

## Out of scope

| | Why |
| --- | --- |
| The confused deputy problem in an MCP proxy | This server calls no other company's API for its users |
| Attacks on a local MCP server | Nothing is installed on the user's computer |
| Stolen phones and laptops | The AI app's own sign-in protects them. A manager can remove the person at once |
| Card payments | None are taken |

## Secrets, and how to change them

A secret's value is typed only into the owner's own terminal, never into a chat. Dev, staging and production have different values.

| Secret | Where it is | How to change it | What that breaks |
| --- | --- | --- | --- |
| `BETTER_AUTH_SECRET` | On the Worker | `openssl rand -base64 32`, then `npx cf workers secrets update BETTER_AUTH_SECRET --worker <name>`, then delete the rows in the D1 table `jwks` | Everyone signs in again |
| `REQUEST_STATE_KEY` | On the Worker | The same, with its own name | Only confirmations waiting for an answer, 5 minutes at most |
| Token signing keys | D1, encrypted | By themselves, every 30 days | Nothing |
| The connector's password (`stockroom_app`) | In Hyperdrive only | `npm run db:connector-password:production`, then `npx cf hyperdrive edit <id> --body "$(cat hyperdrive.json)"`, then delete the file | A few seconds of failed queries |
| The database owner's password | `.dev.vars.*` on the owner's computer | Neon console, the branch, **Roles**, **Reset password** | Migrations, until the file is updated |
| `CLOUDFLARE_API_TOKEN` (`step-21-ci`, expires 2027-03-28) | Two GitHub environments, for `main` only. It can edit Workers and read D1, Hyperdrive and account settings, on this one account | Roll it in the Cloudflare dashboard, then `gh secret set` for both | Deploys, until updated |
| `ANTHROPIC_API_KEY`, `EVALS_PASSWORD` | The staging GitHub environment, and `.dev.vars` | Make a new one, then `gh secret set` | The evaluations, until updated |

If you think one has leaked, change it first and look into it afterwards.

## If something goes wrong

1. **Data of another company was seen:** roll production back ([RELEASE.md](RELEASE.md)), then look into it. Tell the companies involved.
2. **An account was taken over:** a manager runs `remove_member`. Access ends with the next call. `list_audit_log` shows what the account did.
3. **To find out what happened:** the audit log says who and when, and [OBSERVABILITY.md](OBSERVABILITY.md) says why something failed.
