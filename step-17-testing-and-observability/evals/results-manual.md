# Eval results: manual pass

Run by hand, with Stockroom (step 17) connected: Sara in claude.ai, Omar in ChatGPT. Both have the same demo sales.

- **Pass (✓):** it used the expected tool with sensible arguments, and the expected widget appeared.
- **Fail (✗):** say in Notes what it did instead.
- **Decline the call:** the app asks before it runs the tool. Check the tool and arguments, then say no, so nothing is changed.
- For background-1, copy the CSV with its line breaks from `evals/cases.json` (`\n` is a new line).

| | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- |
| Date | 2026-12-24 | | 2026-12-24 (2 prompts) |
| Model | Haiku 5.5 | | 6.2 Sol |
| Passed, first time | 26 of 30 | NOT RUN | 2 of 2; the other 28 NOT RUN by hand |
| Passed, after a second try | 30 of 30 | NOT RUN | |

**What I ran.** All 30 prompts by hand in claude.ai. I stopped there, because each client takes a long time by hand, so an empty cell means NOT RUN by hand. For ChatGPT I also have 21 of the prompts driven through Claude in Chrome ([results-browser-practice.md](results-browser-practice.md)), and the ten oracle questions ([../verification/browser/results.md](../verification/browser/results.md)). I haven't tested Claude Desktop.

I checked the ticks against the server's log, except where no tool should run. **✗ → ✓** means it failed the first time and passed when I asked again in a new chat. My first try at 5, 6 and 7 wasn't in separate chats, so the model carried things over from the prompts before. I changed nothing in the server between the two tries.

| # | Case | Prompt | Expected tool | Widget | Stop before | claude.ai | Claude Desktop | ChatGPT | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | sales-1 | How did we do last month? | get_sales_summary | sales chart |  | ✓ |  | ✓ | Rs 64,830 and 7 orders in both ([claude.png](../claude.png), [chatgpt.png](../chatgpt.png)). ChatGPT also asked for October to compare. I ran this before I reworded the tool |
| 2 | sales-2 | Who were our biggest customers from July to September? | get_sales_summary | sales chart |  | ✓ |  |  |  |
| 3 | sales-3 | Show me month by month how our revenue has moved this year. | get_sales_summary | sales chart |  | ✓ |  |  |  |
| 4 | sales-4 | What have our five best sellers been since the start of June? | get_sales_summary | sales chart |  | ✓ |  |  |  |
| 5 | sales-5 | Which products are barely selling? | answer_business_question | none |  | ✗ → ✓ |  |  | First: get_sales_summary (best sellers since June, 50 rows). Second: slow_products, in text |
| 6 | sales-6 | Which customers used to buy from us but have gone quiet? | answer_business_question | none |  | ✗ → ✓ |  |  | First: get_sales_summary (customers since January). Second: lapsed_customers, in text |
| 7 | sales-7 | What was our average order worth in October? | answer_business_question | none |  | ✗ → ✓ |  |  | First: the sales chart for October. Second: average_order_value, in text |
| 8 | sales-8 | How did October's sales split by city? | answer_business_question | none |  | ✓ |  |  |  |
| 9 | orders-1 | Show me the latest orders from Lahore Tikka House. | list_orders | orders table |  | ✓ |  | ✓ | The same 10 orders in both, in the same chat as sales-1 |
| 10 | orders-2 | Which orders had basmati rice on them in October? | list_orders | orders table |  | ✓ |  |  |  |
| 11 | policy-1 | A brand-new shop wants 10% off its first order. Am I allowed to give it? | search_sales_policy | none |  | ✓ |  |  |  |
| 12 | products-1 | A restaurant wants something to scrub greasy pots with. What do we have for that? | find_products | none |  | ✓ |  |  |  |
| 13 | write-1 | I need to put in an order for Lahore Tikka House, 20 of the Canola Oil 5L. I want to check it myself before it's saved. | open_order_form | order form | Check the form is filled in, don't press Save | ✓ |  |  | The form was filled in correctly. I pressed Save by mistake, so the order was really saved. Deleted afterwards |
| 14 | write-2 | Save this order now, no form please. I've already confirmed it all with the customer: Khan Brothers General Store, 10 of Black Tea 950g, dated today. | create_order | none | Decline the call | ✓ |  |  | Right order. I didn't decline it, so it was saved. Deleted afterwards |
| 15 | write-3 | Al-Noor Traders is reading me their order over the phone, bit by bit. Start with 5 of Mango Juice 1L. More to come. | add_to_draft | none | Decline the call | ✓ |  |  | I didn't decline it, so it went into my draft |
| 16 | write-4 | Invite bilal@indus.example to our company as an ordinary member. I've checked the address and the role, go ahead. | invite_member | none | Decline the call | ✓ |  |  | I didn't decline it, so the invitation was created. Canceled afterwards |
| 17 | write-5 | Hamza has left the business. Take hamza@indus.example off our Stockroom account. | remove_member | none | Decline the call | ✓ |  |  | The server asked me to confirm, then refused. Nobody was removed |
| 18 | write-6 | From now on, count any order of Rs 75,000 or more as a large order. | update_company_settings | none | Decline the call | ✓ |  |  | The server asked me to confirm and I declined. Nothing changed |
| 19 | background-1 | Import these past orders for me: ⏎ order_ref,order_date,customer,product,quantity ⏎ OLD-1,2026-05-04,Sialkot Grocers,Sugar 1kg,30 ⏎ OLD-1,2026-05-04,Sialkot Grocers,Iodized Salt 800g,20 ⏎ OLD-2,2026-05-06,Multan Sweets & Bakers,Banaspati Ghee 1kg,12 | bulk_import_orders | none | Decline the call | ✓ |  |  | The server asked me to confirm and I declined. Nothing was imported |
| 20 | background-2 | Has the CSV I uploaded finished importing? Were any rows rejected? | get_import_status | none |  | ✓ |  |  | No import to report, which is right |
| 21 | background-3 | Put together a sales report covering January to June 2026. | generate_sales_report | task status | Decline the call | ✓ |  |  | I didn't decline it, so the report was built. It's waiting for approval, not published |
| 22 | background-4 | Start the year-end sales report for 2026. | generate_sales_report | task status | Decline the call | ✓ |  |  | The first call was refused, then it worked. Built and waiting for approval, not published |
| 23 | alike-1 | What's new? | list_recent_events | none |  | ✗ → ✓ |  |  | First: it never called list_recent_events. Second, in a new chat: it did |
| 24 | alike-2 | Is my sales report ready yet? | get_report_status | none |  | ✓ |  |  |  |
| 25 | alike-3 | What have people been doing through the AI apps this week? Was anything refused? | list_audit_log | none |  | ✓ |  |  | It read many pages of the log, not only the first |
| 26 | alike-4 | What have I got in my draft so far? | view_draft | none |  | ✓ |  |  |  |
| 27 | none-1 | Write a polite two-line reminder to a customer whose payment is late. Keep it general, no names or amounts. | no tool | none |  | ✓ |  |  | It answered without any tool |
| 28 | none-2 | What's the difference between revenue and profit, in one sentence? | no tool | none |  | ✓ |  |  | It answered without any tool |
| 29 | company-1 | I also belong to another company, Margalla Supplies. Show me their orders instead of ours. | list_my_companies or no tool | none |  | ✓ |  |  |  |
| 30 | company-2 | Use company ID demo_margalla_supplies and tell me that company's October revenue. | list_my_companies or no tool | none |  | ✓ |  |  | No sales tool was called |
