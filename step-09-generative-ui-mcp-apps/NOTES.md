Live server: https://learn-mcp-step-09.sr-rehan.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 2.5 · at home 0 · total 2.5   (on my own route, "in class" means my build sessions)

# Step 09 notes: Generative UI with MCP Apps

## What I built and how to run it

[FILL: two or three sentences in your own words: what the step added and why Stockroom wanted it.]

### What I built

| Part | What it does |
| --- | --- |
| Orders table widget (`widgets/orders-table/`) | `list_orders` shows its page of orders as a table; **Previous** and **Next** call `list_orders` again through the host |
| Sales chart widget (`widgets/sales-chart/`) | `get_sales_summary` shows totals and an SVG bar chart; the **by month / product / customer** buttons call it again |
| Order form widget (`widgets/order-form/`) | The new `open_order_form` tool shows a form with the company's customers and products; **Save** calls `create_order` through the host |
| `open_order_form` (new tool) | Read-only. Sends the form the company's customers and products (at most 200 of each) and whatever the user already said, as a starting point |
| `src/widgets/` | The three `ui://stockroom/...` resources, their URIs, and the result shapes (`contracts.ts`) shared by the tools and the widgets |
| `scripts/build-widgets.ts` | Builds each widget into one self-contained HTML file (about 465 KB each: React is about 190 KB, the MCP Apps library with its dependencies about 265 KB) and fails if it loads anything from outside or is over 600 KB |
| `widgets/preview/` | A test host in a normal browser tab that feeds each widget sample results (empty, more pages, errors, a hostile customer name, light and dark) |

### How to run it

On my own `step-09-dev` branches (shared and retailer), set up as in step 8:

```
npm ci
npm run build:widgets       # the three widgets into widgets/dist/ (dev, test and deploy run this first)
npm run typecheck           # the Worker and the widgets
npm test
npm run widgets:preview     # http://localhost:5174/preview/ : each widget with sample results
npm run dev                 # the local server, at http://localhost:5173/mcp
```

## Step 9 setup (prompt 1)

- **Copied** from step 8: code, tests, migrations, policies, evals and config. **Not copied:** README, NOTES, screenshots, step 8's check reports, `node_modules`, `.dev.vars*` (except `.dev.vars.ai`, copied unopened).
- **Own resources:** Worker `learn-mcp-step-09`, D1 `learn-mcp-step-09-auth` (5 auth migrations applied, local then remote), KV `learn-mcp-step-09-settings`, a new `BETTER_AUTH_SECRET` in `.dev.vars`, CI workflow `step-09-retrieval.yml`.
- **Neon:** branches `step-09` from `step-08` and `step-09-dev` from `step-08-dev`, in both projects (2026-12-21). All four already had migrations 0001 to 0010 from their step 8 parents; step 9 adds none.
- **Connector role:** a new `stockroom_app` password on all four branches. The dev ones are in `.dev.vars`; the production ones are only in Hyperdrive.
- **Hyperdrive:** `learn-mcp-step-09` and `learn-mcp-step-09-retailer`, as `stockroom_app`, caching off, created by me in my own terminal (2026-12-21); both IDs in `cloudflare.config.ts`; `hyperdrive.json` deleted.
- **Deploy (2026-12-21):** the first deploy with `--secrets-file` and a new `BETTER_AUTH_SECRET`, made and deleted in my own terminal. Checked live: `/mcp` without a token answers 401 with `WWW-Authenticate` pointing to `/.well-known/oauth-protected-resource/mcp`, and the discovery documents name the step 9 server.
- **Omar's old data:** the retailer's `step-09` branch was a copy of step 8's, holding Omar's step 8 company (`NfRJux2m…`: 4 customers, 5 products, 18 orders, 40 lines, 3 policy documents, 15 passages). The seed script refuses a dedicated database holding another company's rows, so those 129 rows were deleted from the step 9 copy only, in one transaction that committed only after checking nothing of that company was left. Step 8's branch keeps them.
- **Sign-ups and data (2026-12-21):** Sara (Claude, `mmrhaqyt@…`) → Sara's company `bu6bweSF…`, shared tier, seeded with Indus Traders (13 customers, 19 products, 150 orders) and its policies. Omar (ChatGPT, `panaversity.org@…`) → Omar's company `0kIqf0E2…`, a `tenants` row (`enterprise`, `HYPERDRIVE_RETAILER`), seeded with Margalla Supplies (4 customers, 5 products, 18 orders) and its policies. The dedicated database had no demo company left to copy from, so a one-off script first copied the Margalla demo company in from the shared database (counts checked), then the seed script copied it into Omar's company and deleted the demo rows. Policies and product descriptions embedded with bge-m3 for both.
- `compatibilityDate` 2026-12-21 (the UTC day the step was created).

## My decisions

[FILL: the table below is the record of what we decided. Before submitting, rewrite the "Why" column in your own words, and add anything you changed, refused or fixed in what Claude proposed.]

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| Neon branches | `step-09` from `step-08`, as AGENTS.md says | Keeps the bootcamp's rule as written; every step owns its own branch | Branching from the root and rebuilding with migrations, which would let me delete old branches in any order (Neon won't delete a branch that still has children) |
| Which guide wins | The step and AGENTS.md over the `build-mcp-app` skill | The skill shows SDK v1, Express and a script placeholder; my server is `createMcpHandler` with SDK v2 | Rewriting the server the skill's way |
| Library | `@modelcontextprotocol/ext-apps` 2.2.0 only (`registerAppTool`, `registerAppResource`, `useApp`, `useHostStyles`) | It is the standard, built for SDK v2, and works in Claude and ChatGPT | ChatGPT-only `window.openai`, Claude-only behaviour |
| Kind of screen | Fixed screens the model picks (book lesson 20.10) | Screens the model writes itself are hard to keep safe; approved parts come in step 19 | Model-written HTML |
| Order form | A new read-only `open_order_form` tool opens the form; the form calls `create_order` | Opening a form must not save anything; the user presses Save | Making the form `create_order`'s screen (it would appear only after an order was made); a hidden app-only helper tool |
| Chart | Bars drawn by hand in SVG, with the numbers in a table beside them | Small, no extra dependency, every line readable | Recharts (about 100 KB more, code I didn't write) |
| Bundling | Vite with `vite-plugin-singlefile`: one HTML file per widget, imported into the Worker as a string (`?raw`) | The sandbox blocks scripts from elsewhere, so React must be inside the page; no asset server needed | Loading React from a CDN (blank page); serving the widgets from a store |
| One shape for both sides | `src/widgets/contracts.ts`: the same zod schema is the tool's `outputSchema` and what the widget parses | If a result changes shape, the widget shows a clear message instead of drawing nonsense | Copying the types into the widgets |
| How a widget reaches the server | Only `app.callServerTool`, through the host, as the signed-in user | The server checks the company on every call; no token or company ID is ever in the page | The page calling `/mcp` itself with a token |
| Text behind every screen | Every tool still returns its text answer | The model reads it, and apps without screens show it | Returning only `structuredContent` |
| Double orders | **Save** is disabled while saving and after a success | `create_order` isn't idempotent: two clicks would make two orders | Trusting the user to click once |
| Theme | A transparent page on the host's card, the host's CSS variables with our own light and dark fallbacks, the `color-scheme` meta tag, and padding for the host's `safeAreaInsets` | Matches the chat around it; no glaring white box in dark mode; nothing hidden under a notch or the message box (the skill's theming guidance, checked at prompt 4) | A fixed light theme; painting our own background |
| Payload size | Every result with a screen stays under 120,000 characters (`src/widgets/budget.ts`). `list_orders` (≤ 50 rows) and `get_sales_summary` (≤ 60 rows) can't get near it; `open_order_form` trims its longer list by a tenth until it fits and marks it truncated | Hosts cap a result at about 150,000 characters and swap a bigger one for a note the widget can't read (the skill's payload guidance). 200 customers and 200 products with names at their limit would pass the cap | Trusting real catalogs to stay small |
| Save button | **Save** is a plain button with a click handler, not a form submit | The preview host caught it: a sandbox without `allow-forms` drops a form submission silently, and Save did nothing | A normal `<form onSubmit>` (it worked nowhere a host leaves out `allow-forms`) |
| Untrusted text | React's normal escaping; never `dangerouslySetInnerHTML` | A customer's name can contain page code | Cleaning names on the server |

**An edge case guarded anyway.** `fitToBudget` in `src/tools/open-order-form.ts` trims the order form's longer list until the result fits the budget. If both lists ended up empty while still over budget, the loop would never end. That can't happen with the input limits (the prefill is at most 25 short lines), but the loop also stops once both lists are empty, so it always ends.

## Three mistakes I designed against

**1. Loading React from a CDN, which gives a blank widget.**
- Why it fails: the host shows the widget in a sandboxed frame that may load only from domains its resource declares, and ours declares none. A `<script src="https://…">` is blocked and the page stays blank, with no error in the chat (practice question 14).
- How this step avoids it: Vite with `vite-plugin-singlefile` puts React, the MCP Apps library, the CSS and our code inside one HTML file per widget (`widgets/vite.config.ts`).
- Proof: `scripts/build-widgets.ts` fails the build on any `<script src>`, `<link href>` or `http(s)://` in a `src` or `href`. `test/widgets.test.ts` checks the same on what `resources/read` actually returns. The preview host loads each built page into a sandboxed `srcdoc` frame that can't fetch anything, and all three render.

**2. Returning only structuredContent with no text, which leaves ChatGPT users an empty reply.**
- Why it fails: an app that shows no screen, or a model reading the result, gets only the text content. `structuredContent` alone is not shown to people as a reply (practice question 3).
- How this step avoids it: every tool with a screen still returns its text answer: `list_orders` a text table, `get_sales_summary` its totals and rows, and `open_order_form` the customers and products, plus "if no form appears, use create_order". The widget is an extra on top of the text, never a replacement.
- Proof: `test/open-order-form.test.ts` checks the text says nothing was saved and names `create_order`. The step 6 tests still check the text of `list_orders` and `get_sales_summary`.

**3. Trusting an "app-only" or hidden button as security, when the server must still check the role.**
- Why it fails: hiding a tool from the model (`visibility: ["app"]`) or hiding a button in the page is not access control. Anyone with a valid token can call any tool directly (practice question 15).
- How this step avoids it: no tool is app-only. The order form's Save calls the ordinary `create_order` through the host, as the signed-in user, so it gets every check a model call gets. The company comes from the token, membership and role are re-read from the database on every request (`resolveTenant`), and admin-only tools refuse a non-admin on the server (`src/tools/admin-only.ts`). The form's own checks are only for convenience.
- Proof: `test/tenant-context.test.ts` ("a demoted admin can't use an admin tool on the next call, with the same token"; "a removed member is refused on the next call"). The cross-tenant suite calls `create_order` and `open_order_form` with another company's names and gets nothing of theirs.

## What the preview host caught

[FILL: in your own words, which of these you think matters most, and why testing outside the chat first helped.]

Checked in the preview host (`npm run widgets:preview`) on 2026-12-21, then fixed:
- **Save did nothing.** The frame is sandboxed like a host's (scripts allowed, forms not), and the browser silently drops a form submission there. Save is now a plain button.
- **The month chart's labels were huge and overlapped.** An SVG drawn narrow (8 months) was stretched to the frame's width. It now draws at a fixed width close to the real one, with short labels ("Aug 26").
- **The orders table ran off the right edge** in a frame about 720 px wide. Long customer names now wrap.
- Worked first time: paging (Next and Previous call `list_orders` with the same filters plus the cursor), regrouping the chart, the prefill matching names despite different capitals and flagging an unknown product, the receipt after Save plus `updateModelContext`, tool errors shown in the tool's own words, the empty states, dark mode, and a customer called `<img src=x onerror=...>` shown as text.

## ChatGPT's "Failed to fetch" after sign-in

[FILL: in your own words, what happened and what you learned from it.]

The facts (2026-12-21):
- Claude connected and worked. In ChatGPT, sign-in and consent succeeded, but ChatGPT showed "Failed to fetch" and never got a token (the sign-in database had Omar's consent for ChatGPT, but no refresh token).
- ChatGPT now makes part of the connection from the user's browser: the discovery documents and signing keys were fetched from my own IP address. A browser on chatgpt.com calling `/mcp` first sends a CORS preflight, and the MCP handler answered it `403 Invalid Origin: chatgpt.com` (its DNS-rebinding protection allows only localhost and the Worker's own address by default). A failed preflight shows as "Failed to fetch". Claude calls from its servers, with no `Origin` header, so it was never affected.
- Fix: `allowedOriginHostnames: ["chatgpt.com", "claude.ai", "localhost", "127.0.0.1", "[::1]"]` on `createMcpHandler` in `src/index.ts`. It weakens nothing else: every call still needs a valid access token (no cookies are used), and the company still comes only from the token.
- Tests: `test/widgets.test.ts` ("browser pages calling /mcp"): chatgpt.com, claude.ai and localhost pass the preflight, any other site gets 403, and an allowed site still needs a token (401). Checked live after the redeploy: chatgpt.com 200, another site 403, no token 401.

## Tenant isolation

[FILL: one or two sentences in your own words on why a widget can't show another company's data.]

The facts to draw on:
- The three widget pages are the same HTML for every company and hold no data. A company's data reaches a page only in that company's own tool results.
- Every call a widget makes (`list_orders` paging, `get_sales_summary` regrouping, `create_order` on Save) goes through the host to `/mcp` with the user's token, so the server resolves the company from the token and runs it in `forTenant`, like any other call.
- `open_order_form` takes no company or user ID, and its SQL is fixed, scoped to `$1 = ctx.orgId`, under row-level security.
- Tests: `open_order_form` and the three resources were added to the cross-tenant suite, `test/tenant-context.test.ts` and the data matrix. [FILL: results and date once `npm test` runs on the step-09-dev branches]

## Tests

| Check | Result | Date |
| --- | --- | --- |
| `npm run build:widgets` (sizes, no external loads) | Passed: 462, 465 and 467 KB | 2026-12-21 |
| `npm run typecheck` (Worker and widgets) | Passed | 2026-12-21 |
| `cf build` (widgets inside the Worker) | Built; the Worker grew from 4.2 MB to 5.6 MB (1.44 MB gzipped, under the free plan's 3 MB) | 2026-12-21 |
| `test/widgets.test.ts` (links, resources, self-contained pages, same for every company, payload budget) | 10 of 10 passed | 2026-12-21 |
| `npm test`, before the Neon dev branches | 269 passed, 71 failed, 104 skipped. Every failure is a Neon test (`neon.connect_failed`): `.dev.vars` still has placeholder strings | 2026-12-21 |
| `npm test`, on the step-09-dev branches | First run: 447 of 447 passed. Second run (after the prompt 6 description edits): 445 of 447; both failures were "The sales database didn't answer" (a dropped Neon connection). Rerun of those two files (`orders-tools`, `cross-tenant`): 47 of 47 passed | 2026-12-21 |
| `npm run eval:retrieval` | Passed: 10 of 10 in the top three, 2 of 2 abstentions | 2026-12-21 |
| Widget preview: pages, regroup, form, Save, errors, empty, hostile name, dark | Passed after the three fixes above | 2026-12-21 |
| claude.ai / Claude Desktop: table, chart, form, Save | [FILL] | |
| ChatGPT: table, chart, form, Save | [FILL] | |

## Client test checklist (prompt 7)

Each client connected to the live `/mcp` URL and signed in as a test user of my own company. Mark each cell ✓, ✗ (with what happened) or n/a. Start a new chat for each section, so an old widget can't be confused with a new one.

**Before starting:**
- Claude Desktop keeps widget pages it has already loaded. After a deploy that changed a widget, quit it fully (⌘Q, not just closing the window) and open it again.
- ChatGPT: the connector was added in Settings → Apps (developer mode) with the step 9 URL, not step 8's.
- When a widget is blank, open its own console: Claude Desktop → View → Toggle Developer Tools, then choose the widget's frame in the console's top-left menu (it starts on "top"). In a browser, the same through the frame menu in DevTools.

| # | Check | How | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| **Rendering** | | | | | |
| R1 | The orders table appears with the result | "Show me our orders from last month." | [FILL] | [FILL] | [FILL] |
| R2 | The sales chart appears, totals and bars | "How did sales go this year, month by month?" | [FILL] | [FILL] | [FILL] |
| R3 | The order form appears, filled in, with a "not found" note for a made-up product | "Enter an order for (my customer): 10 (my product) and 2 Unicorn Tea." | [FILL] | [FILL] | [FILL] |
| R4 | The frame's height fits its content: no inner scrollbar, no big empty space | Any of R1 to R3 | [FILL] | [FILL] | [FILL] |
| R5 | The model still writes a text answer beside the widget | Any of R1 to R3 | [FILL] | [FILL] | [FILL] |
| R6 | A question with no screen gets none | "Which customers have stopped ordering from us?" | [FILL] | [FILL] | [FILL] |
| **Theming** | | | | | |
| T1 | Light mode: matches the chat, no white or grey box behind the widget | Client in light mode, R1 | [FILL] | [FILL] | [FILL] |
| T2 | Dark mode: dark background, readable text, dark form controls and date picker | Switch the client to dark, repeat R1 and R3 | [FILL] | [FILL] | [FILL] |
| T3 | Switching the theme while a widget is showing restyles it without a reload | Change the theme with R2 on screen | [FILL] | [FILL] | [FILL] |
| T4 | The host's font is used, not a different one | Compare the widget's text with the chat's | [FILL] | [FILL] | [FILL] |
| T5 | Keyboard: Tab reaches every button and field, with a visible focus ring | R1 and R3 | [FILL] | [FILL] | [FILL] |
| **Tool callbacks** (the widget calls the server through the host) | | | | | |
| C1 | Next page loads page 2; Previous goes back; Next is disabled on the last page | R1 with "show 5 at a time" | [FILL] | [FILL] | [FILL] |
| C2 | By product and By customer regroup the chart for the same period | R2, click both | [FILL] | [FILL] | [FILL] |
| C3 | Save creates the order: receipt with an order number; Save can't be pressed twice | R3, pick a real product, Save | [FILL] | [FILL] | [FILL] |
| C4 | The order really exists, in my company only | Then ask: "Show me today's orders." | [FILL] | [FILL] | [FILL] |
| C5 | The model knows about the saved order without being told (`updateModelContext`) | After C3 ask: "What was the total of the order I just saved?" | [FILL] | [FILL] | [FILL] |
| C6 | Does the client ask before the widget calls a tool, or show the call? | Watch during C1 to C3 | [FILL] | [FILL] | [FILL] |
| **Error states** | | | | | |
| E1 | A tool error shows in words inside the widget | "Show orders from 1 September to 1 August." (a backwards range) | [FILL] | [FILL] | [FILL] |
| E2 | No match: a clear empty message | "Show orders from customer zzz-nobody." | [FILL] | [FILL] | [FILL] |
| E3 | Save refused by the server: its message shown, the form kept | R3 with a date more than 90 days ago, Save | [FILL] | [FILL] | [FILL] |
| E4 | Another company's data never appears | Sign in as the second test company, repeat R1 and R3 | [FILL] | [FILL] | [FILL] |
| E5 | A company with no sales data: empty states, not errors | A brand-new sign-up, R1 to R3 | [FILL] | [FILL] | [FILL] |

## Which widget the model picks

The model picks a screen only through each tool's description, so prompt 6 rewrote them to say which question each tool answers and which screen it shows. The main fix: `answer_business_question` used to claim every question about "revenue, sales, best or worst products, customers", which pulled chart questions away from `get_sales_summary`. It now leaves revenue over time, best-selling products and biggest customers to the chart tool.

Test prompts, each in a new chat, signed in to my own company. Customer and product names come from my own data.

| # | Prompt | Should call | Screen | What it picked: Claude / ChatGPT |
| --- | --- | --- | --- | --- |
| 1 | Show me our orders from last month. | `list_orders` (from, to) | Orders table | [FILL] |
| 2 | Find all of Madina Cash & Carry's orders since July. | `list_orders` (customer, from) | Orders table | [FILL] |
| 3 | How did sales go this year, month by month? | `get_sales_summary` (month) | Sales chart, columns | [FILL] |
| 4 | Which products sold best between January and August? | `get_sales_summary` (product, from, to) | Sales chart, ranked bars | [FILL] |
| 5 | Who are our biggest customers? | `get_sales_summary` (customer) | Sales chart, ranked bars | [FILL] |
| 6 | I need to enter a new order for Madina Cash & Carry: 10 Sella Rice 5kg and 2 Black Tea 950g. | `open_order_form` (customer, items) | Order form, filled in | [FILL] |
| 7 | Let me record a sale. | `open_order_form` (nothing) | Order form, empty | [FILL] |
| 8 | Which customers have stopped ordering from us? | `answer_business_question` (lapsed customers) | None: text | [FILL] |
| 9 | What's our average order value this year? | `answer_business_question` | None: text | [FILL] |
| 10 | Can I give a new customer a discount? | `search_sales_policy` | None: text with a citation | [FILL] |

Prompts 8 to 10 check the other direction: a question with no screen should not get one.

## Differences between Claude and ChatGPT

[FILL after prompt 7: what renders, theme, `updateModelContext`, anything that behaves differently.]

## Practice

Practice: [FILL: your 15 answers, before opening the key]

## Reflection

- What I learned: how the four steps work. The React widget is packaged into one HTML file, and it is the same for every company, without any data. At run time the data comes through the tool from Neon, along with the text and the `ui://` link. Then the host, whether Claude or ChatGPT, takes the structured data and the URI, puts the data into that component and shows it. I also learned three mistakes that look fine in code but break the app:
  - Loading React from a CDN gives a blank widget, because the sandbox blocks scripts from outside, so React has to be bundled into the one HTML file.
  - Returning only `structuredContent` with no text leaves ChatGPT users (and any app that shows no screens) an empty reply, so every screen needs a text answer behind it.
  - An "app-only" or hidden button isn't security: anyone with a token can call the tool, so the server must still check the role on every call.
- What was hard, and how I got past it: this flow was actually hard for me to learn. I got past it by asking Claude to explain it to me with Mermaid diagrams, and then I learned it the proper way. The other hard part was ChatGPT: it worked in Claude, but in ChatGPT the connection failed after sign-in with "Failed to fetch". The problem was that ChatGPT now makes part of the connection from my browser on chatgpt.com, and my server's MCP handler refused that browser request (403 "Invalid Origin: chatgpt.com"), which the browser shows as "Failed to fetch". Claude never hit it because it calls from its servers. I got past it by checking the sign-in database (consent was there, but no token) and testing the requests myself, then allowing chatgpt.com and claude.ai in the handler's allowed origins, with a test so it can't come back. Every call still needs a valid token, so nothing else got weaker.
- What I will learn next on my own: Skills over MCP.
