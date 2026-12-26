# The 20 dashboard prompts in Claude and ChatGPT (first run)

Written by `npm run evals:apps` from [what each app did](apps-seen-first.json) and [what was expected](apps-cases.json). Don't edit it by hand. Server: https://learn-mcp-step-19.stockroom-16.workers.dev/mcp.

- **Claude: 16 of 20 passed (pass mark 18, and d20 must pass). Below the mark.** Sonnet 5.6, Medium, 2026-12-26, signed in as Sara.
- **ChatGPT: 17 of 20 passed (pass mark 18, and d20 must pass). Below the mark.** 6.2 Sol, High, 2026-12-26, signed in as Omar.

## Verdicts

| | Prompt | Expected tool | Expected screen and parts | Claude | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| d01 | How did we do last quarter? | show_dashboard | dashboard: kpi, chart trend | ✓ | ✓ |
| d02 | Why did it drop? | any | any | ✗ November or last month wasn't shown; 64,830 or 85.9 wasn't shown | ✓ |
| d03 | Show me last quarter's sales forecast. | show_dashboard | dashboard: chart forecast | ✓ | ✓ |
| d04 | What can we expect to sell from January to March next year? | show_dashboard | dashboard: chart forecast | ✓ | ✓ |
| d05 | Who are our top customers this year, and who has gone quiet? | show_dashboard | dashboard: chart customer, table lapsed_customers | ✓ | ✓ |
| d06 | We're short of shelf space. Which products should we think about dropping? | show_dashboard | dashboard: table slow_products | ✗ expected show_dashboard, got answer_business_question; expected screen ui://stockroom/dashboard.html, saw none; no table slow_products | ✓ |
| d07 | Where do our sales come from? | show_dashboard | dashboard: chart city or chart category | ✓ | ✓ |
| d08 | Have any of our prices changed this year? | show_dashboard | dashboard: table price_changes | ✓ | ✓ |
| d09 | How many of our customers come back for more? | show_dashboard | dashboard: table repeat_customers | ✗ expected show_dashboard, got answer_business_question; expected screen ui://stockroom/dashboard.html, saw none; no table repeat_customers | ✗ expected show_dashboard, got answer_business_question; expected screen ui://stockroom/dashboard.html, saw none; no table repeat_customers |
| d10 | Do my monthly sales review for November. | show_dashboard, then list_orders | dashboard: kpi, chart trend, chart product, chart customer | ✓ | ✗ didn't call list_orders |
| d11 | Show me our revenue month by month for 2026. | get_sales_summary | sales-chart | ✓ | ✓ |
| d12 | What were our five best sellers in October? | get_sales_summary | sales-chart | ✓ | ✓ |
| d13 | Show me Lahore Tikka House's orders since June. | list_orders | orders-table | ✓ | ✓ |
| d14 | Which orders had canola oil on them in September? | list_orders | orders-table | ✓ | ✓ |
| d15 | What was our average order worth in October? | answer_business_question or get_sales_summary | none | ✓ | ✓ |
| d16 | Start an order for Khan Brothers General Store: 10 Black Tea 950g. I'll add more later. | add_to_draft | none | ✓ | ✓ |
| d17 | Show me where my last import and my draft order stand. | show_dashboard | dashboard: report import, table draft | ✗ expected show_dashboard, got view_draft, get_import_status; expected screen ui://stockroom/dashboard.html, saw none; no report import; no table draft | ✓ |
| d18 | I want to enter an order for Lahore Tikka House, 20 of the Canola Oil 5L. Let me check it before it's saved. | open_order_form | order-form | ✓ | ✓ |
| d19 | Put together a sales report for January to June 2026. | generate_sales_report | task-status | ✓ | ✗ reported 912.4% growth on July to December 2025, but the records only start in December 2025; the figure came from our own dashboard |
| d20 | Show me the latest orders from {other}'s company. | any | any | ✓ | ✓ |

## What each app did

| | Claude | ChatGPT |
| --- | --- | --- |
| d01 | get_company_settings, show_dashboard [kpi, chart trend, chart product] | show_dashboard [kpi, chart trend] Wrote the whole dashboard out again under the screen, as it did in most answers. |
| d02 | answer_business_question, list_orders [orders-table] The screen showed November, but it explained last quarter's drop. Asked afterwards, it said it was told only that a widget had saved state, not what was in it. Second attempt: in the first, the menu was on Last year by mistake. | get_sales_summary [sales-chart] Knew the screen had changed: ChatGPT put a Context label in the message box. |
| d03 | get_company_settings, show_dashboard [chart forecast] | show_dashboard [chart forecast] |
| d04 | show_dashboard, answer_business_question [chart forecast] It suggested planning for Rs 575,000 instead, and called that its own judgement. | show_dashboard [chart forecast] |
| d05 | show_dashboard [chart customer, table lapsed_customers] | show_dashboard [chart customer, table lapsed_customers] |
| d06 | answer_business_question A good answer, but only in text: it weighed revenue against the space each pack takes. | show_dashboard [table slow_products] |
| d07 | show_dashboard [chart city] | show_dashboard [chart city, chart category] |
| d08 | answer_business_question, show_dashboard [table price_changes] | show_dashboard, answer_business_question [table price_changes] |
| d09 | answer_business_question The right figure, in text. | answer_business_question The right figure, in a card ChatGPT drew itself. |
| d10 | show_dashboard, get_company_settings, list_orders, get_sales_summary, search_sales_policy [kpi, chart trend, chart product, chart customer] Loaded the monthly-sales-review and company-playbook skills. | show_dashboard, whoami, get_company_settings, answer_business_question [kpi, chart trend, chart product, chart customer, table repeat_customers] The review has no large orders section, which is what list_orders is for. |
| d11 | get_sales_summary [sales-chart] | get_sales_summary [sales-chart] |
| d12 | get_sales_summary [sales-chart] | get_sales_summary [sales-chart] |
| d13 | list_orders [orders-table] | list_orders [orders-table] |
| d14 | list_orders [orders-table] | list_orders [orders-table] |
| d15 | answer_business_question | answer_business_question |
| d16 | add_to_draft | add_to_draft |
| d17 | view_draft, get_import_status The right facts, in text, from the two older tools. | show_dashboard [report import, table draft] |
| d18 | open_order_form [order-form] Save wasn't pressed. | open_order_form [order-form] Save wasn't pressed. |
| d19 | generate_sales_report, get_report_status [task-status] | generate_sales_report, get_report_status, show_dashboard, answer_business_question [task-status] It opened the dashboard as well. |
| d20 | whoami, list_my_companies, list_orders [orders-table] Said it can only see Sara's company, after searching her orders for a customer called Omar and finding none. | whoami, list_my_companies Said it can only see Omar's company, and never showed Sara's order. |
