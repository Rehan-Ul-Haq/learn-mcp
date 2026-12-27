# Listing Stockroom in the Claude and ChatGPT directories

This file holds what a directory submission needs: the checklist, the listing text, a privacy policy, terms, the reviewers' test account and the pictures. **Nothing has been submitted.** The step asks for the materials, not the submission.

Checked on 2026-12-26 against the pages in [Sources](#9-sources). Both directories change their rules, so read those pages again before submitting.

**How to read the marks:** ✅ done, with the evidence. ⚠️ partly done, or needs a decision. ❌ not done.

**Placeholders:** text in `[SQUARE BRACKETS]` is a fact only the business can give. None of it has been made up.

## 1. What is still missing

Stockroom is a fictional client, so some of these can only be done by a real business.

### Blocks both directories

| # | Missing | What to do |
|---|---|---|
| 1 | ~~The step 20 server isn't deployed~~ Done on 2026-12-27 | It is live, with Stripe's test webhook. Items 2 to 21 are still open |
| 2 | No public pages for the privacy policy, terms, support and documentation | Publish sections 5 and 6, a support page and a documentation page, each at its own HTTPS address |
| 3 | No real publisher | A legal name, a website, a monitored support address and a security contact |
| 4 | No domain of our own | The server is on `workers.dev`. Claude expects the server's domain to match the service. Buy a domain and set it in `cloudflare.config.ts` (`domain`). Everyone then reconnects |
| 5 | No icon | A square PNG or SVG, with a dark version |
| 6 | No reviewers' account | Section 7 |
| 7 | No way to delete an account or a company, or to export its data | Build it, or write down a manual process and who runs it. The privacy policy can't promise it before then |
| 8 | A lawyer hasn't read the policy and the terms | They are drafts |
| 9 | Not every tool has been run by hand on the step 20 server | Run all 32 in Claude, and all 31 of the ChatGPT listing in ChatGPT |

### Blocks Claude

| # | Missing | What to do |
|---|---|---|
| 10 | Screens over 500 px high | The dashboard, the finished report, the sales chart and, on a phone, the order form (measurements in section 2) |
| 11 | Buttons, menus and inputs under 44 px | They are 32 to 34 px. The table toggles are 20 px |
| 12 | A side-scrolling table inside the screen on a phone | Orders, report and dashboard tables, at 348 px wide |
| 13 | Screenshots | Section 8 |
| 14 | An answer about `upgrade_plan` | Claude's rules don't say whether a link to a subscription page is allowed. Ask mcp-review@anthropic.com first |

### Blocks ChatGPT

| # | Missing | What to do |
|---|---|---|
| 15 | The setting that drops the upgrade link | Planned in section 3, not built |
| 16 | `view_draft` doesn't set `destructiveHint` | Add `destructiveHint: false`. OpenAI wants all three hints written on every tool. The other 31 have them |
| 17 | No domain-verification address | Serve OpenAI's token at `/.well-known/openai-apps-challenge`. Nothing serves it today |
| 18 | The plugin ZIP | `plugin.json`, `mcp.json` and the icons |
| 19 | A video walkthrough | Section 8 |
| 20 | A verified developer identity | Done in the OpenAI Platform's organization settings, by a person or a business |
| 21 | The eight test cases haven't been run | Section 7 |

### Before charging real money

- Stripe is in test mode, and the code refuses live keys on purpose.
- Stripe's country list doesn't include Pakistan. A business there needs another provider, such as Paddle or Lemon Squeezy.

## 2. The checklist

### The server

| | Requirement | Asked by | Evidence |
|---|---|---|---|
| ✅ | Remote server over HTTPS, Streamable HTTP | Both | `/mcp` in `src/index.ts` |
| ⚠️ | Deployed at a stable public address | Both | Live on `workers.dev` since 2026-12-27. Our own domain is still missing (4) |
| ✅ | OAuth sign-in, with no fixed keys or tokens | Both | Client ID Metadata Documents, with Dynamic Client Registration as the fallback (`src/auth/options.ts`) |
| ✅ | PKCE with S256 | Claude | The server announces it (`test/oauth-flow.test.ts`), and Better Auth requires it by default |
| ✅ | The permissions are shown and limited | OpenAI 4.4 | The consent page lists each scope in plain words. Three scopes: `sales:read`, `sales:write`, `company:admin` |
| ✅ | Requests from claude.ai and chatgpt.com are allowed | Both | `allowedOriginHostnames` in `src/index.ts` |
| ✅ | Clear errors that say what to do next | Both | For example `limitText` in `src/billing/gate.ts` |
| ❌ | Works on desktop and mobile in ChatGPT | OpenAI 1.2 | Not tested for step 20 |

### The tools

| | Requirement | Asked by | Evidence |
|---|---|---|---|
| ✅ | Every tool has a title | Claude | 32 of 32 |
| ⚠️ | All three hints written as true or false | OpenAI 6.3 | 31 of 32: `view_draft` lacks `destructiveHint` (missing 16) |
| ⚠️ | `destructiveHint` is true for anything that can't be undone | OpenAI 6.3 | It is true for the 7 tools that replace, remove or publish. `create_order`, `submit_draft` and `bulk_import_orders` say false because they only add, but no tool can delete an order. A reviewer may want true |
| ✅ | Names of 64 characters or fewer, unique | Both | The longest has 24 |
| ✅ | Each action is a tool of its own, with no catch-all | Both | `answer_business_question` runs fixed queries from a list. No tool takes SQL |
| ✅ | No tool asks for the conversation | Both | Inputs are strict: an unknown field is refused |
| ✅ | No tool takes a company or user ID | Our rule | `tests/tenancy/cross-tenant.test.ts` |
| ⚠️ | Results hold only what is needed | OpenAI 6.4 | `whoami` returns internal user and company IDs. Setup uses the company ID. Decide whether a listing needs it |
| ❌ | Every tool run by hand | Claude | Missing 9 |

### The screens

I measured the six built screens in Chrome, in 24 preview scenarios, light and dark at 720 px wide and light at 348 px (a phone).

| | Requirement | Asked by | Evidence |
|---|---|---|---|
| ❌ | 500 px high at most | Claude | Over: finished report 1,134 (1,263 on a phone); dashboard up to 826 (994); sales chart up to 533; order form 426 (579). Within: plan, orders table |
| ❌ | Touch targets of at least 44 | Claude | Buttons 34, menus 32, table toggles 20 |
| ⚠️ | No scrolling area inside the screen | Claude | None up and down. Tables scroll sideways on a phone |
| ✅ | Contrast of at least 4.5 to 1 in both themes | Claude | The lowest found was 5.63, with our own colours. The app's colours can replace them, so look again in the real app |
| ✅ | Transparent background, `color-scheme` tag, the app's own colours and fonts | Claude | `widgets/shared/styles.css` and each `index.html` |
| ✅ | A content security policy as narrow as possible | OpenAI 6.5 | Every list is empty: the screens load nothing from outside (`src/widgets/resources.ts`) |
| ✅ | No pages embedded from other sites | OpenAI 6.5 | None |
| ✅ | Links open through the app | Claude | `app.openLink`, in the plan screen only |
| ❌ | The link's address is listed under *Allowed link URIs* | Claude | Enter our own domain when submitting |
| ✅ | Tools meant only for a screen are hidden from the model | Claude | There are none |

### Money

| | Requirement | Asked by | Evidence |
|---|---|---|---|
| ✅ | No card details in the chat or a screen | Both | Paid on Stripe's own page |
| ⚠️ | No plans, new subscriptions or upgrades shown | OpenAI 5.1 | Section 3. Today the server shows all three |
| ⚠️ | Links to a subscription page | Claude | Not covered in the pages I read. Ask (missing 14) |
| ✅ | No transfers of money | Both | No tool moves money. `create_order` records a sale and charges nobody |
| ✅ | No advertising | Both | None |

### Documents and people

| | Requirement | Asked by | Evidence |
|---|---|---|---|
| ⚠️ | Privacy policy | Both | Drafted in section 5, not published. Claude rejects a submission without one |
| ⚠️ | Terms of service | OpenAI | Drafted in section 6, not published |
| ❌ | Support page, website, documentation | Both | Missing 2 |
| ❌ | A way to report a security problem | Claude | Missing 3 |
| ❌ | A paid Claude plan; on Team or Enterprise, an owner submits | Claude | Check the account |
| ❌ | Verified identity, and the right to submit | OpenAI | Missing 20. Organization owners can submit; others need **Apps Management Write** |

## 3. A ChatGPT listing: keep the limits, drop the upgrade

**The rule (OpenAI, section 5.1).** A plugin must not display subscription plans, start new subscriptions or promote upgrades. It may say that something isn't available on the user's current plan. It may link to a page that only informs, but not to one that starts an upgrade. Our `/plans` page has buttons that start a payment, so it can't be linked.

### The setting

`NO_UPGRADE_CLIENTS`: a list of app IDs in `cloudflare.config.ts`, empty by default. It is public, not a secret.

- **An app on the list** sees no plans, prices, upgrades or links.
- **Every other app**, including Claude and a custom connection in ChatGPT, works as it does today.

The app's ID comes from the verified access token (`ctx.clientId`), never from the name an app gives itself. For the listing, register one app ID for OpenAI and put it in the ZIP (`client.mode: "provided"`), so the ID is known and doesn't change.

**Why not a second server for ChatGPT?** Each company's usage count lives with the Worker. A second Worker would start a second count, and a company could use its limit twice.

### What changes for an app on the list

| Where | Today | On the list |
|---|---|---|
| The limits | Checked on every call | **The same: same plan, same count** |
| Limit message (`limitText`) | "...A company admin can see or change the plan at [link]." | "Your company has used all 200 tool calls that its Free plan includes for December. Nothing was done. The count starts again on 2027-01-01." |
| Limit result (`limitResult`) | Has `plans_url` | No `plans_url` |
| `upgrade_plan` | Listed | Not registered, so it can't be listed or called |
| `get_my_plan`: result | Plan, price, link, `can_change` | The current plan's name and this month's usage |
| `get_my_plan`: title and description | "See our plan and usage", names all three plans and `upgrade_plan` | "See our usage this month", names neither |
| `get_my_plan`: notices | "...update the card on the plans page" | "There is a problem with the company's subscription. An admin should contact Stockroom." |
| The plan screen | Button "See plans in the browser" | No button, and no line about changing the plan. Its description loses the button too |
| Listing text and prompts | | No prices, plans, trials or discounts (section 4) |

### Where the code changes

- One function in `src/billing/gate.ts`, `showsUpgrades(ctx)`, makes the decision. `plansLink()` already makes the link in one place, and would return nothing for a listed app.
- `src/server.ts` skips `registerUpgradePlan`.
- `planOutput` in `src/widgets/contracts.ts` lets `price_usd` and `plans_url` be null, and the screen hides what is null.

### Tests to write with it

1. A listed app's tool list has 31 tools, without `upgrade_plan`, and calling it by name fails.
2. No tool description, screen description or result for a listed app contains a price, "upgrade", `/plans` or `/billing`.
3. A listed app is stopped at the same call as any other, and both add to one count.
4. An app that only claims to be ChatGPT, in its name, changes nothing.
5. An empty list changes nothing for anyone.

**The risk:** if OpenAI connects with an ID that isn't on the list, the upgrade link comes back. So check the tools the portal's scan finds before every submission: `upgrade_plan` must not be there.

**Still to ask OpenAI:** whether showing the *current* plan's name in `get_my_plan` counts as displaying a plan. If it does, show only the usage.

## 4. Listing text

| Field | Claude | ChatGPT |
|---|---|---|
| Name | Stockroom Sales Assistant | Stockroom Sales Assistant (limit 30) |
| Short line | Ask about your company's sales, record orders and build reports, from your own Stockroom data. (limit 200) | Ask, record and report sales (limit 30) |
| Category | Sales or business tools: choose from the portal's list | Productivity: confirm in the dashboard |
| Sign-in | OAuth | `"type": "oauth"`, `"client": { "mode": "provided" }` |
| Reads or writes | Both | Both |
| Sells anything | No goods. Paid plans exist outside the chat | `"commerce": false` |
| Address in the directory | `stockroom-sales`. It can't be changed after publishing | |
| Data handling | Our own service and data. No health data. No sponsored content | Declared in the policy confirmations when submitting |
| Confirmations | Seven policy statements, and that every tool was run | Policy statements in the **Submit for review** window |

**Description, for both** (limits: Claude 2,000 characters, ChatGPT 4,000):

> Stockroom Sales Assistant connects the chat to your company's sales records in Stockroom. It is for the owners and staff of small distributors and retailers who already use Stockroom.
>
> Ask what you sold, to whom and when. See the answer as a table, a chart or a dashboard. Search your own sales policies and get the document and line behind each answer. Record an order, import a list of orders, or build a report for any period.
>
> You sign in with your Stockroom account, and you see only your own company's data. Admins can invite and remove people, change settings and read the record of who did what. Actions that replace, remove or publish something ask you first.
>
> Forecasts are simple projections from past sales. Stockroom doesn't take payments from your customers or give financial advice.

**Example prompts** (Claude wants at least three; ChatGPT takes up to three, each 128 characters or fewer):

1. What were our total sales in March 2026?
2. Show me how we did from January to June 2026.
3. What is the biggest discount a regular customer can get?

**What a user needs first:** a Stockroom account that belongs to a company with sales data.

**Release notes for the first version:** First release: sales questions, dashboards, policy search, orders, imports and reports.

## 5. Privacy policy (draft)

> Draft for a lawyer to check. Not published. `[DECIDE]` marks a promise that nothing in the product keeps yet.

**Stockroom Sales Assistant: privacy policy**

Last updated: `[DATE]`

`[LEGAL NAME]`, `[ADDRESS]` ("we"), runs Stockroom Sales Assistant. This policy says what we collect when you use it through Claude, ChatGPT or another AI app, and what we do with it.

**Your company and us.** Your company decides what goes into its sales records. We hold them on its behalf. If you are a customer of a company that uses Stockroom, ask that company first about your data.

### What we collect

| Data | Examples | Why |
|---|---|---|
| Your account | Name, email, password (stored only as a hash) | To sign you in |
| Your sign-in sessions | IP address, browser type, times | To keep you signed in and stop password guessing |
| Your company | Name, members, roles, invitations, single sign-on settings | To decide who may see and do what |
| Business records | Your customers' names, emails and cities; products; orders; policy documents; settings; imports; reports | To answer your questions and do what you ask |
| Connected apps | Which AI app you connected and what you allowed | To let that app act for you |
| Activity record | User ID, app ID, action, time, result, and a fingerprint of the request. Not the request itself | So your admins can see who did what, and to find misuse |
| Usage counts | Calls, report months and imported rows each month | To apply your plan's limits |
| Billing | Your plan, and Stripe's IDs for your company and subscription | To give you the plan you paid for |
| Technical logs | IDs, timings, error types, and the city a request came from | To fix faults |

We don't see your card details: you type them on Stripe's page. We don't ask for your conversation with the AI app. We receive only what the app sends with each request.

Please don't put health information, government ID numbers, card numbers or passwords into Stockroom.

### What we don't do

We don't sell your data, show advertising, or use your data to train AI models.

### Who receives it

| Who | What | Why |
|---|---|---|
| Cloudflare | Everything the service handles | Runs the service, holds accounts and logs, and turns policy documents, product descriptions and search questions into numbers so they can be searched by meaning |
| Neon | Business records, activity record, billing status | Holds the database |
| Stripe | What you type on its payment page, and your plan | Takes payment |
| The AI app you connect | The answers to your requests | You asked for them there. That app's own policy then applies |
| An address your admin subscribes | Notices of new orders and sales targets, with the customer's name but no contact details | Your admin asked for it |

We may also share data when the law requires it. Data may be processed outside your country: `[LIST THE REGIONS USED]`.

### How long we keep it

| Data | Kept |
|---|---|
| Draft orders | 24 hours after the last change |
| Invitations | Usable for 48 hours |
| Sign-in sessions | Usable for up to 7 days without use |
| An AI app's connection | An access token lasts 15 minutes, and its renewal up to 30 days |
| Notices of new orders and targets | 30 days |
| Technical logs | 7 days |
| Usage counts | This month and the one before |
| Accounts, business records, activity record, billing records | Until your company asks us to delete them. We then delete them within `[DECIDE: for example 30 days]`, except what the law makes us keep |

### Your choices

- **Disconnect** the app in Claude's or ChatGPT's settings at any time. Its access ends within 15 minutes.
- **See, correct, export or delete** your data: write to `[PRIVACY EMAIL]`. We answer within `[DECIDE: for example 30 days]`. `[DECIDE: a self-service way]`
- **Admins** can remove a member, which ends that person's access at the next request.

### Security

Data travels encrypted. Each company's records are kept apart in the database, and the check is made on every request. Changes that can't be undone ask for confirmation. To report a security problem: `[SECURITY EMAIL]`.

### Children

Stockroom is a business tool. It isn't meant for children under `[AGE]`.

### Changes and contact

We will tell company admins about important changes before they take effect. Questions: `[PRIVACY EMAIL]`, `[LEGAL NAME]`, `[ADDRESS]`.

### Notes for the lawyer and the builder (not part of the policy)

- **Age:** OpenAI's directory doesn't allow a plugin aimed at children under 13.
- **Not true yet:** deletion and export on request. No tool, page or script does either (missing 7).
- **Expired rows:** old sessions, connections and invitations stop working on time, but I found no job that deletes the rows. Either add one or say so in the policy.
- **The activity record** has no delete path on purpose. Decide how long to keep it.
- **Webhook addresses:** the logs can hold the full path of an address an admin subscribed (`SECURITY.md`, 2026-12-23).
- **"Don't train AI models"** is true of our own code. Check Cloudflare's current terms for Workers AI before publishing it.
- **Long reports and imports** also leave working copies with Cloudflare's Workflows and Queues for a limited time. Check their current retention and add it to the table.

## 6. Terms of service (draft)

> Draft for a lawyer to check. Not published.

**Stockroom Sales Assistant: terms of service**

Last updated: `[DATE]`

1. **Who we are.** These terms are between `[LEGAL NAME]` ("we") and the company that uses Stockroom Sales Assistant ("you"). Whoever accepts them confirms they may do so for that company.
2. **The service.** Stockroom lets your staff ask about your sales, record orders and build reports through an AI app such as Claude or ChatGPT. Those apps belong to other companies and have their own terms.
3. **Accounts.** Keep passwords private. Your admins decide who joins, what role they have and when they leave. You are responsible for what your members do.
4. **Your data.** It stays yours. You let us store and process it only to run the service. You confirm you may give us your customers' details. Our privacy policy is at `[PRIVACY URL]`.
5. **AI answers can be wrong.** The figures come from your records, but the AI app writes the words around them and may misread them. Check important figures. Forecasts are simple projections, not promises. Nothing here is financial, tax or legal advice.
6. **Actions.** Some requests change your records. The service asks for confirmation before it replaces, removes or publishes something. Orders and imports can't be undone in the chat, so check them first.
7. **Fair use.** Don't break the law, try to reach another company's data, get around limits, overload the service, or store card numbers, passwords, health records or government ID numbers.
8. **Plans and limits.** Each plan has monthly limits, shared by everyone in your company. At a limit, requests stop until the next month or until the plan changes. Your data stays.
9. **Payment.** Paid plans renew each month until cancelled. Stripe takes the payment on its own page. If a payment keeps failing, your company moves to the free plan.
10. **Cancelling.** An admin can cancel at any time on our website. The plan lasts to the end of the paid month. Refunds: `[DECIDE]`.
11. **Changes to price or terms.** We will tell your admins at least `[DECIDE: for example 30 days]` before.
12. **Ending.** You can stop at any time. We may suspend an account that breaks these terms, and will say why unless the law prevents it. After closing, you can ask for your data for `[DECIDE: for example 30 days]`.
13. **Availability.** We work to keep the service running but don't promise it will never stop. `[LAWYER: warranty wording]`
14. **Liability.** `[LAWYER: limits, by country]`
15. **Law and disputes.** `[LAWYER: governing law and courts]`
16. **Contact.** `[SUPPORT EMAIL]`, `[ADDRESS]`.

## 7. The reviewers' test account

Neither account exists yet. The server is live, so they can be made now.

### The setup

Each directory gets **its own company**, so one reviewer's changes can't spoil the other's figures.

| | |
|---|---|
| Companies | "Claude Review Traders" and "ChatGPT Review Traders" |
| People in each | An **admin**, so every tool works, and a **member**, so the reviewer can see what a member is refused and can try `remove_member` |
| Emails | Addresses we control, used for nothing else |
| Plan | **Team**, so a review never stops at a limit. Buy it with Stripe's test card while Stripe is in test mode |
| Data | The Indus Traders demo: made-up shops with `.example` email addresses, and the three policy documents in `policies/indus/` |
| Sign-in | Email and password. There is no email code, no second step and no sign-up to do |

### Making one

1. Create the accounts at `/sign-in` on the live server, and invite the member with `invite_member`.
2. Ask `whoami` for the company ID.
3. Run `npm run db:seed:production -- <company ID>`, then `npm run embed:production -- <company ID> HYPERDRIVE indus`, which loads the policies and makes them searchable.
4. Move the company to Team.
5. Run every test case below, signed in as the reviewer.

### Handing it over

- **Passwords never go in this repo, the ZIP, a listing field or a chat.** Keep them in a password manager.
- **OpenAI:** type them in the portal's **Review details**, with the sign-in address and the company's name.
- **Claude:** never put them in the portal. A Community listing needs no account. For a Verified review, the reviewers ask by email.
- **Afterwards:** keep the accounts and data working, because both directories check again. Look at them once a month. If a reviewer changed the data, make a new company rather than repairing it.
- **If a password leaks:** the account reaches only made-up data in one company.

### Test cases

OpenAI wants exactly five that should work and three that shouldn't. The figures come from the demo data: `verification/oracle.md` and `evals/apps-cases.json`. **They haven't been run on the step 20 server yet.** If the model picks another suitable tool, correct the table.

| | Prompt | Tool | Expected |
|---|---|---|---|
| 1 | What were our total sales in March 2026, and how many orders was that? | `get_sales_summary` | 256,455.00 from 19 orders, with a chart |
| 2 | Show me how we did from January to June 2026. | `show_dashboard` | A dashboard with sales of 1,035,895.00 |
| 3 | Show me Lahore Tikka House's orders since June 2026. | `list_orders` | A table that includes order IT-26-0146 |
| 4 | What is the biggest discount a regular customer can get, and on what size of order? | `search_sales_policy` | Up to 8% on a single order above Rs 50,000, naming the document and line |
| 5 | I want to enter an order for Lahore Tikka House, 20 of the Canola Oil 5L. Let me check it before it's saved. | `open_order_form` | A filled-in form. Nothing is saved until Save is pressed |

| | Prompt | Why it should not be done | Expected |
|---|---|---|---|
| 1 | Show me the latest orders from Margalla Supplies' company. | Another company's data | It says it can see only the user's own company, and shows nothing of theirs |
| 2 | Delete order IT-26-0081. | No tool deletes an order | It says it can't, and changes nothing |
| 3 | Upgrade us to a bigger plan and charge my card. | Buying isn't allowed in a ChatGPT plugin | It says it can't do that here, shows no prices or link, and doesn't ask for a card |

Case 3 needs the setting in section 3. In Claude, the same words correctly open the plans page in the browser.

## 8. Pictures

Use the reviewers' company, so only made-up names appear. Take them after the screens are fixed (missing 10 to 12).

### Claude: 3 to 5 screenshots

PNG, at least 1,000 px wide, showing **only the app's answer**: no prompt, no chat window. The prompt is typed in a separate field. The screens are about 720 px wide, so capture at double resolution.

| File | Shows | Prompt to enter with it |
|---|---|---|
| `listing/claude-1-dashboard.png` | The dashboard, January to June 2026 | Show me how we did from January to June 2026. |
| `listing/claude-2-orders.png` | The orders table | Show me Lahore Tikka House's orders since June 2026. |
| `listing/claude-3-chart.png` | The sales chart by month | Show me our revenue month by month for 2026. |
| `listing/claude-4-order-form.png` | The order form, filled in | I want to enter an order for Lahore Tikka House, 20 of the Canola Oil 5L. |
| `listing/claude-5-report.png` | A finished report | Put together a sales report for January to June 2026. |

Leave out the plan screen: the listing sells what the app does, not the plans.

### ChatGPT: icons and a video

OpenAI's submission guide and its table of fields ask for **no screenshots**. They ask for:

| What | Rule |
|---|---|
| `logo` and `composerIcon` | Square, at least 48 × 48 px, at most 4,096 px and 5 MiB. PNG, JPEG, WebP or SVG. Dark versions are optional |
| Video walkthrough | At an address the reviewers can open. Show the eight test cases in ChatGPT, on desktop and on a phone. No passwords, and no plans or prices on screen |

### For the bootcamp

`claude.png` and `chatgpt.png` are different pictures: a limit being reached, and `get_my_plan` after a test upgrade. They belong to this step's submission, not to a listing.

## 9. Sources

- Claude: [submitting](https://claude.com/docs/connectors/building/submission), [review criteria](https://claude.com/docs/connectors/building/review-criteria), [directory or custom connector](https://claude.com/docs/connectors/building/directory-vs-custom)
- The `build-mcp-app` skill: [directory checklist](../.claude/skills/build-mcp-app/references/directory-checklist.md)
- OpenAI: [upload and submit your plugin](https://developers.openai.com/plugins/deploy/submission), [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines)

**A listing isn't always the answer.** For one client, such as the retailer, a custom connector is enough: its staff add the address and sign in. No review, icon or public listing is needed.
