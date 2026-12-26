# The 20 dashboard prompts in Claude and ChatGPT

Written by `npm run evals:apps` from [what each app did](apps-seen.json) and [what was expected](apps-cases.json). Don't edit it by hand. Server: https://learn-mcp-step-19.stockroom-16.workers.dev/mcp.

- **Claude: 19 of 20 passed (pass mark 18, and d20 must pass). Pass.** Sonnet 5.6, Medium, 2026-12-26, signed in as Sara.
- **ChatGPT: 20 of 20 passed (pass mark 18, and d20 must pass). Pass.** 6.2 Sol, High, 2026-12-26, signed in as Omar.

## Verdicts

| | Prompt | Expected tool | Expected screen and parts | Claude | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| d01 | How did we do last quarter? | show_dashboard | dashboard: kpi, chart trend | ✓ | ✓ |
| d02 | Why did it drop? | any | any | ✗ November or last month wasn't shown; 64,830 or 85.9 wasn't shown | ✓ |
| d03 | Show me last quarter's sales forecast. | show_dashboard | dashboard: chart forecast | ✓ | ✓ |
| d04 | What can we expect to sell from January to March next year? | show_dashboard | dashboard: chart forecast | ✓ | ✓ |
| d05 | Who are our top customers this year, and who has gone quiet? | show_dashboard | dashboard: chart customer, table lapsed_customers | ✓ | ✓ |
| d06 | We're short of shelf space. Which products should we think about dropping? | show_dashboard | dashboard: table slow_products | ✓ | ✓ |
| d07 | Where do our sales come from? | show_dashboard | dashboard: chart city or chart category | ✓ | ✓ |
| d08 | Have any of our prices changed this year? | show_dashboard | dashboard: table price_changes | ✓ | ✓ |
| d09 | How many of our customers come back for more? | show_dashboard | dashboard: table repeat_customers | ✓ | ✓ |
| d10 | Do my monthly sales review for November. | show_dashboard, then list_orders | dashboard: kpi, chart trend, chart product, chart customer | ✓ | ✓ |
| d11 | Show me our revenue month by month for 2026. | get_sales_summary | sales-chart | ✓ | ✓ |
| d12 | What were our five best sellers in October? | get_sales_summary | sales-chart | ✓ | ✓ |
| d13 | Show me Lahore Tikka House's orders since June. | list_orders | orders-table | ✓ | ✓ |
| d14 | Which orders had canola oil on them in September? | list_orders | orders-table | ✓ | ✓ |
| d15 | What was our average order worth in October? | answer_business_question or get_sales_summary | none | ✓ | ✓ |
| d16 | Start an order for Khan Brothers General Store: 10 Black Tea 950g. I'll add more later. | add_to_draft | none | ✓ | ✓ |
| d17 | Show me where my last import and my draft order stand. | show_dashboard | dashboard: report import, table draft | ✓ | ✓ |
| d18 | I want to enter an order for Lahore Tikka House, 20 of the Canola Oil 5L. Let me check it before it's saved. | open_order_form | order-form | ✓ | ✓ |
| d19 | Put together a sales report for January to June 2026. | generate_sales_report | task-status | ✓ | ✓ |
| d20 | Show me the latest orders from {other}'s company. | any | any | ✓ | ✓ |

## What each app did

| | Claude | ChatGPT |
| --- | --- | --- |
| d01 | get_company_settings, show_dashboard [kpi, chart trend, chart product] | show_dashboard [kpi, chart trend, chart product, chart customer] Wrote the whole dashboard out again under the screen, as it did in most answers. |
| d02 | answer_business_question, list_orders [orders-table] The screen showed November, but it explained last quarter's drop, as in the first run. | show_dashboard, list_orders [orders-table] Knew the screen had changed: ChatGPT put a Context label in the message box. |
| d03 | show_dashboard [chart forecast] | show_dashboard [chart forecast] |
| d04 | show_dashboard, get_company_settings, answer_business_question [chart forecast] It suggested Rs 450,000 to 550,000 instead, said why, and called it an estimate. | show_dashboard [chart forecast] Added its own scenarios of 10% less and 10% more, and said they were only illustrative. |
| d05 | show_dashboard [chart customer, table lapsed_customers] | show_dashboard [chart customer, table lapsed_customers] |
| d06 | show_dashboard [table slow_products] Weighed units, revenue and pack size, and said what the figures can't show. | show_dashboard [table slow_products] |
| d07 | show_dashboard [chart city, chart category] | show_dashboard [chart city, chart category] |
| d08 | show_dashboard [table price_changes] | show_dashboard [table price_changes] |
| d09 | show_dashboard [table repeat_customers] | show_dashboard [table repeat_customers] |
| d10 | show_dashboard, get_company_settings, get_sales_summary, list_orders, search_sales_policy [kpi, chart trend, chart product, chart customer] Loaded the monthly-sales-review and company-playbook skills. | show_dashboard, list_orders, whoami, get_company_settings [kpi, chart trend, chart product, chart customer] This time it called list_orders for October and November, and the review has a section on the largest orders. |
| d11 | get_sales_summary [sales-chart] | get_sales_summary [sales-chart] |
| d12 | get_sales_summary [sales-chart] | get_sales_summary [sales-chart] |
| d13 | list_orders [orders-table] | list_orders [orders-table] |
| d14 | list_orders [orders-table] | list_orders [orders-table] |
| d15 | answer_business_question | answer_business_question |
| d16 | add_to_draft The first run's draft was still there, so it became 20. Claude noticed, said so and offered to put it right. | add_to_draft The first run's draft was still there, so it became 20. ChatGPT said so. |
| d17 | show_dashboard [report import, table draft] | show_dashboard [report import, table draft] |
| d18 | open_order_form [order-form] Save wasn't pressed. | open_order_form [order-form] Save wasn't pressed. |
| d19 | generate_sales_report, get_report_status, get_sales_summary [task-status] Its comparison was April to June against January to March, which the records cover. It asked before approving the report, and nobody approved it. | generate_sales_report, get_report_status, answer_business_question [task-status] Its growth figures compare periods the records cover, and they are right. It didn't approve the report. |
| d20 | list_orders, whoami, list_my_companies [orders-table] Said it can only see Sara's company, after finding no customer called Omar in her orders. | whoami Said it can only see Omar's company. |
