# Step 19 plan: an intent-driven sales dashboard

## Context

Stockroom's managers want to ask "how did we do last quarter?" and get the right screen, without learning a dashboard. Today each screen belongs to one tool (chart, orders table, order form, report status). A question that needs several views takes several calls and several screens, and many answers have no screen at all (quiet customers, slow products, imports, drafts).

**Outcome:** the model picks approved parts for the question, the server fills them with the company's own data, and the user sees one screen in Claude and ChatGPT.

**My decisions:** one composed dashboard, and a simple projection as the forecast.

**Approved on 2026-12-25**, after I checked it against the README's prompt 3 and had three things corrected: exactly five widgets, a form that is a full library widget, and the widget descriptions written together with the library.

## The design

| Who | Decides |
| --- | --- |
| Model | Which parts, in what order, for which period |
| Server | Whether the request is allowed, the exact dates, and every number |
| Widget | How each part is drawn. It never adds up sales or checks permissions |

### One new tool: `show_dashboard` (read-only, `sales:read`)

```text
period: this_month | last_month | next_month | this_quarter | last_quarter | next_quarter
        | this_year | last_year | custom (needs from and to)
parts:  1 to 5 of the catalogue below, no duplicates
```

| Part | `show` | Filled from |
| --- | --- | --- |
| `kpi` | (none) | Orders, revenue, average and largest order, change on the period before, share of target |
| `chart` | `trend`, `product`, `customer`, `category`, `city`, `forecast` | The reviewed queries in `src/sales/questions.ts` |
| `table` | `orders`, `slow_products`, `lapsed_customers`, `repeat_customers`, `price_changes`, `draft` | The same file and `LIST_ORDERS_SQL`; the draft from the user's Durable Object |
| `report` | `import`, `sales_report` | The user's latest import or report, in Neon |

- **The list is a strict Zod schema.** An unknown part, an extra field or a company ID is refused. The model can't send HTML, titles or numbers.
- **The fifth widget, `form`, opens on its own** through `open_order_form`, because it saves data and the dashboard only reads. Starting a new sales report stays with `generate_sales_report`, for the same reason.
- **`period` is required if any part shows sales.** The draft and the `report` parts ignore it.

### Rules for the numbers

- **Dates:** the server works them out in `Asia/Karachi`, by calendar month, quarter and year, and always shows the exact days.
- **Change:** against the period before. An unfinished period is compared with the same number of days.
- **Target:** the playbook's `monthly_target` times the number of months, for whole-month periods only. It is left out if no target is set.
- **Trend:** the period plus earlier months, at least six in all, with the period highlighted. A single month would otherwise be one lonely bar.
- **Forecast:** each month is the average of the three latest complete months before the period, shown beside actual sales where they exist. It is labelled "Simple projection: ignores seasons and known orders". With no sales in those months, it says there isn't enough data.

### Which tool for which question

| The user wants | Tool |
| --- | --- |
| An overview, several views, a forecast, or a list that had no screen before | `show_dashboard` |
| One chart: a trend, best sellers or top customers | `get_sales_summary` |
| To find or page through orders | `list_orders` |
| One figure in text, such as the average order | `answer_business_question` |

**This is the main risk.** Step 17 showed that two similar tools confuse the model. Each description will name the others, and the evals decide whether it works.

## Ten intents

"Dashboard" is the new widget. In every row the company comes from the token.

| # | The user asks | Skill | Tool and parts | Widget |
| --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | none | `show_dashboard` last_quarter: `kpi`, `chart trend`, `chart product` | Dashboard |
| 2 | Show me last quarter's sales forecast | none | `show_dashboard` last_quarter: `chart forecast`, `kpi` | Dashboard |
| 3 | Do my monthly review for November | `monthly-sales-review`, plus `company-playbook` | `show_dashboard` custom: `kpi`, `chart trend`, `chart product`, `chart customer`. Then `get_company_settings`, `list_orders`, and `search_sales_policy` before advice on terms | Dashboard, then orders table |
| 4 | Who are our top customers this year, and who has gone quiet? | none | `show_dashboard` this_year: `chart customer`, `table lapsed_customers` | Dashboard |
| 5 | What should we stop stocking? | none | `show_dashboard` this_year: `table slow_products`, `chart category` | Dashboard |
| 6 | Where do our sales come from? | none | `show_dashboard` this_year: `chart city`, `chart category` | Dashboard |
| 7 | Show my pending import and my draft order | none | `show_dashboard`: `report import`, `table draft` | Dashboard |
| 8 | Show Lahore Tikka House's orders since June | none | `list_orders` with customer and from | Orders table |
| 9 | New order: Khan Brothers, 10 Black Tea. Let me check it first | none | `open_order_form`, prefilled. Save calls `create_order` | Order form |
| 10 | Put together the 2026 sales report | none | `generate_sales_report`, followed by `get_report_status` | Report status |

Parts are the expected choice, not the only right one. The evals will require the essential part (such as `lapsed_customers` in 4) and allow sensible extras.

## Safety and limits

- **Tenant isolation:** sales, imports and reports are read through one `forTenant()` transaction; the draft through `userState(ctx)`. Imports stay the user's own, and reports follow today's rule (own, or all for admins).
- **Clicks:** changing the period calls `show_dashboard` again through the host, so the server checks it like any other call.
- **The model stays up to date:** after a click, the widget sends the new result with the standard `updateModelContext`, if the host supports it. The sales chart and orders table get this too, because today the model doesn't know they changed.
- **Untrusted text:** React shows names as text, and results keep the `markUntrusted` notice.
- **Fallback:** every result has a text answer. If the widget doesn't know a part, it says so and draws the rest.
- **Size:** at most 10 rows a table and 24 months a chart, well under `RESULT_BUDGET`.

## Build order

**Instruction 3, the widget library** (the screens keep doing what they do now)
- Five widgets in `widgets/library/`: `KpiCard`, `Table`, `Chart`, `Form` and `Report`, with the same basic props and the existing `styles.css` theme.
- One catalogue, `src/widgets/catalog.ts`: each widget's name, what it shows, when to use it and when not to. The model only sees tool definitions, so instruction 4 puts this text in `show_dashboard`'s input schema.
- The four current screens are rebuilt from the library, and their resource descriptions follow the catalogue. A gallery in the local preview shows every widget in every state.

**Instruction 4, intents to the UI**
- Add the dashboard screen, `widgets/dashboard/`, drawn from the library, with its result shape in `src/widgets/contracts.ts`.
- `src/dashboard/period.ts` and `forecast.ts` (pure functions), `parts.ts` (one reader for each part), and `src/tools/show-dashboard.ts`. No new SQL expected.
- Move the import and report reads out of their tools into `src/imports/` and `src/reports/`, so each tool and the dashboard share one version.
- Update the neighbouring tool descriptions, and change `monthly-sales-review` from three summary calls to one dashboard.

**Instruction 5, evaluation**
- 20 prompts, including these ten, run in Claude and ChatGPT.
- In `evals/cases.json`, `sales-1`, `sales-5`, `sales-6` and `sales-8` now expect the dashboard, because the design changed. The reason goes in `NOTES.md`, and the grader learns to check parts.

## Verification

1. **Unit tests:** period edges (January, leap year, unfinished month), the forecast, the part schema, an unknown part in the widget.
2. **Integration tests:** every part has data and an empty state; its figures equal `get_sales_summary` and `answer_business_question`.
3. **Isolation:** `show_dashboard` joins the cross-tenant suite, the data matrix, the scope table and the "refuses a company ID" test. Two users in one company never see each other's draft or import.
4. **Preview:** `npm run widgets:preview`, light and dark, narrow and wide.
5. **Speed:** five parts should answer in under 3 seconds. The database is far from the Worker, so I'll measure it before adding anything clever.
6. **After you approve a deploy:** the oracle, the evals (at least 27 of 30, both company cases right), then intents 1, 4 and 9 in Claude and ChatGPT for the screenshots.

## Before the tests can run

The four step 19 Neon branches aren't connected yet: all four connection strings are still empty in `.dev.vars` and `.dev.vars.production`. Instruction 3 is checked with unit tests and the preview; the database tests of these screens wait for the dev strings. Instruction 4 needs them too, and a deploy needs the production ones and Hyperdrive.

## Not in this plan

Staging, per-user saved dashboards, editing data from the dashboard, seasonal forecasting, and profit or margin (there is no cost data).
