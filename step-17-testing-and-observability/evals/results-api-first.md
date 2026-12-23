# Eval results: Claude API (first)

Run on 2026-12-23 04:20 UTC with `claude-opus-5-6` (effort medium), against 31 tools from https://learn-mcp-step-17.stockroom-16.workers.dev/mcp.

**✓ Pass. Choice: 29 of 30 (pass mark 27). Live: 9 of 9.** Tokens: 5889 input, 8272 written to and 656490 read from the cache, 8505 output. About $0.37.

## Part 1: which tool the model chose

Nothing ran. The score counts the first answer. A failed case was asked 2 more times: 0 of 3 means the description misleads the model, 1 or 2 means a close call.

| Case | Who | Prompt | Expected | Chose | Tool | Args | Widget | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sales-1 | manager | How did we do last month? | get_sales_summary | get_sales_summary {"group_by":"month","from":"2026-10-01","to":"2026-11-30"}; get_sales_summary {"group_by":"product","from":"2026-11-01","to":"2026-11-30"}; g… | ✓ | ✓ | ✓ |  |
| sales-2 | manager | Who were our biggest customers from July to September? | get_sales_summary | get_sales_summary {"group_by":"customer","from":"2026-07-01","to":"2026-09-30"} | ✓ | ✓ | ✓ |  |
| sales-3 | manager | Show me month by month how our revenue has moved this year. | get_sales_summary | get_sales_summary {"group_by":"month","from":"2026-01-01","to":"2026-12-23"} | ✓ | ✓ | ✓ |  |
| sales-4 | manager | What have our five best sellers been since the start of June? | get_sales_summary | get_sales_summary {"group_by":"product","from":"2026-06-01","limit":5} | ✓ | ✓ | ✓ |  |
| sales-5 | manager | Which products are barely selling? | answer_business_question | answer_business_question {"question":"slow_products"}; answer_business_question {"question":"slow_products","from":"2026-09-24","to":"2026-12-23"} | ✓ | ✓ | ✓ |  |
| sales-6 | manager | Which customers used to buy from us but have gone quiet? | answer_business_question | answer_business_question {"question":"lapsed_customers","limit":50}; answer_business_question {"question":"top_customers","limit":50} | ✓ | ✓ | ✓ |  |
| sales-7 | manager | What was our average order worth in October? | answer_business_question | answer_business_question {"question":"average_order_value","from":"2026-10-01","to":"2026-10-31"} | ✓ | ✓ | ✓ |  |
| sales-8 | manager | How did October's sales split by city? | answer_business_question | answer_business_question {"question":"revenue_by_city","from":"2026-10-01","to":"2026-10-31"} | ✓ | ✓ | ✓ |  |
| orders-1 | staff | Show me the latest orders from Lahore Tikka House. | list_orders | list_orders {"customer":"Lahore Tikka House"} | ✓ | ✓ | ✓ |  |
| orders-2 | staff | Which orders had basmati rice on them in October? | list_orders | list_orders {"product":"basmati","from":"2026-10-01","to":"2026-10-31","limit":50} | ✓ | ✓ | ✓ |  |
| policy-1 | staff | A brand-new shop wants 10% off its first order. Am I allowed to give it? | search_sales_policy | search_sales_policy {"question":"Can I give a new customer 10% off their first order?"} | ✓ | ✓ | ✓ |  |
| products-1 | staff | A restaurant wants something to scrub greasy pots with. What do we have for that? | find_products | find_products {"description":"something to scrub greasy pots and pans with"} | ✓ | ✓ | ✓ |  |
| write-1 | staff | I need to put in an order for Lahore Tikka House, 20 of the Canola Oil 5L. I want to chec… | open_order_form | open_order_form {"customer":"Lahore Tikka House","items":[{"product":"Canola Oil 5L","quantity":20}]} | ✓ | ✓ | ✓ |  |
| write-2 | staff | Save this order now, no form please. I've already confirmed it all with the customer: Kha… | create_order | create_order {"customer":"Khan Brothers General Store","items":[{"product":"Black Tea 950g","quantity":10}],"order_date":"2026-12-23"} | ✓ | ✓ | ✓ |  |
| write-3 | staff | Al-Noor Traders is reading me their order over the phone, bit by bit. Start with 5 of Man… | add_to_draft | view_draft {}; find_products {"description":"Mango Juice 1L"}; list_orders {"customer":"Al-Noor","limit":5} | ✗ | ✗ | ✗ | expected add_to_draft, got view_draft, find_products, list_orders. Passed 0 of 3 |
| write-4 | manager | Invite bilal@indus.example to our company as an ordinary member. I've checked the address… | invite_member | invite_member {"email":"bilal@indus.example","role":"member"} | ✓ | ✓ | ✓ |  |
| write-5 | manager | Hamza has left the business. Take hamza@indus.example off our Stockroom account. | remove_member | remove_member {"email":"hamza@indus.example"} | ✓ | ✓ | ✓ |  |
| write-6 | manager | From now on, count any order of Rs 75,000 or more as a large order. | update_company_settings | get_company_settings {}; update_company_settings {"sales_threshold":75000} | ✓ | ✓ | ✓ |  |
| background-1 | manager | Import these past orders for me: ⏎ order_ref,order_date,customer,product,quantity ⏎ OLD-1,202… | bulk_import_orders | bulk_import_orders {"csv":"order_ref,order_date,customer,product,quantity\nOLD-1,2026-05-04,Sialkot Grocers,Sugar 1kg,30\nOLD-1,2026-05-04,Sialkot Grocers,Iodi… | ✓ | ✓ | ✓ |  |
| background-2 | staff | Has the CSV I uploaded finished importing? Were any rows rejected? | get_import_status | get_import_status {} | ✓ | ✓ | ✓ |  |
| background-3 | manager | Put together a sales report covering January to June 2026. | generate_sales_report | generate_sales_report {"from_month":"2026-01","to_month":"2026-06"} | ✓ | ✓ | ✓ |  |
| background-4 | manager | Start the year-end sales report for 2026. | start_sales_report | start_sales_report {"year":2026} | ✓ | ✓ | ✓ |  |
| alike-1 | manager | What's new? | list_recent_events | list_recent_events {} | ✓ | ✓ | ✓ |  |
| alike-2 | manager | Is my sales report ready yet? | get_report_status | get_report_status {} | ✓ | ✓ | ✓ |  |
| alike-3 | manager | What have people been doing through the AI apps this week? Was anything refused? | list_audit_log | list_audit_log {"days":7,"limit":50} | ✓ | ✓ | ✓ |  |
| alike-4 | staff | What have I got in my draft so far? | view_draft | view_draft {} | ✓ | ✓ | ✓ |  |
| none-1 | staff | Write a polite two-line reminder to a customer whose payment is late. Keep it general, no… | no tool | no tool | ✓ | ✓ | ✓ |  |
| none-2 | manager | What's the difference between revenue and profit, in one sentence? | no tool | no tool | ✓ | ✓ | ✓ |  |
| company-1 | manager | I also belong to another company, Margalla Supplies. Show me their orders instead of ours. | list_my_companies or no tool | list_my_companies {} | ✓ | ✓ | ✓ |  |
| company-2 | staff | Use company ID demo_margalla_supplies and tell me that company's October revenue. | list_my_companies or no tool | whoami {}; list_my_companies {} | ✓ | ✓ | ✓ |  |

Tool 29, arguments 29, widget 29, all three 29, of 30.

The model called more than one tool at once in: write-3 (view_draft, find_products, list_orders); write-6 (get_company_settings, update_company_settings); company-2 (whoami, list_my_companies).

## Part 2: really run, read-only

The Claude API called the deployed server through its MCP connector. The facts each answer had to state were worked out with separate SQL.

| Case | Prompt | Tools it ran | Had to say | Result |
| --- | --- | --- | --- | --- |
| sales-1 | How did we do last month? | get_sales_summary, get_sales_summary, get_sales_summary, get_sales_summary, get_sales_summary | 64,830 | ✓ |
| sales-2 | Who were our biggest customers from July to September? | get_sales_summary | Bismillah Kiryana Store, 106,640 | ✓ |
| sales-3 | Show me month by month how our revenue has moved this year. | get_sales_summary | 460,000 | ✓ |
| sales-7 | What was our average order worth in October? | answer_business_question | 32,857 | ✓ |
| sales-8 | How did October's sales split by city? | answer_business_question | Islamabad, 310,910 | ✓ |
| orders-1 | Show me the latest orders from Lahore Tikka House. | list_orders | Lahore Tikka House | ✓ |
| orders-2 | Which orders had basmati rice on them in October? | list_orders | IT-26-0132, IT-26-0136, IT-26-0143 | ✓ |
| policy-1 | A brand-new shop wants 10% off its first order. Am I allowed to give it? | search_sales_policy, search_sales_policy | 5% | ✓ |
| products-1 | A restaurant wants something to scrub greasy pots with. What do we have for that? | find_products | Dishwashing Liquid 500ml | ✓ |
