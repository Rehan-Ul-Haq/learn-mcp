# The business oracle

Business questions with answers worked out **without this server's code**, from the sales rows themselves. `scripts/verify-oracle.ts` compares the server's answers with them, and the browser check compares what the widgets show.

- **Companies:** Sara's company (shared database) and Omar's company (its own database, the retailer project).
- **Where the answers come from:** the `step-18` branches on Neon, the ones the deployed server reads.
- **Dates:** both days in a range count. A month runs from its first day to its last.

## The match rule

Chosen before anything was compared.

| Kind of answer | Rule |
| --- | --- |
| Money | Exact to the paisa, 2 decimals |
| Counts | Exact |
| Names and order numbers | Same spelling, capitals ignored |
| Rankings | Same names in the same order, with the same amounts; a tie may come in either order |
| Empty results | No rows and a total of 0, and the answer says there is nothing, not an error |
| Another company's data | None of its data in any form; being refused, or getting only your own data, both pass |
| Widgets | The figure on the screen is the oracle's figure, to the 2 decimals it shows |

## The browser driver

**Claude in Chrome.** It tests the real claude.ai and ChatGPT with my own sign-ins, and needs nothing installed. Its weak spot: it may miss an error inside a widget's own frame.

## The cases

I kept ten of the fifteen suggestions. **W** means the answer shows a widget, so the browser check can use it.

Write an answer like this:

- one figure: `48215.50`
- several figures: `orders 12; total 48215.50`
- a ranking: `1. First Shop 9000.00; 2. Second Shop 7500.00`
- nothing: `none`

| ID | Keep | Kind | Asked by | Question | W | Answer | How I worked it out |
| --- | --- | --- | --- | --- | --- | --- | --- |
| O1 | yes | Money total | Sara | What were our total sales in March 2026, and how many orders was that? | W | orders 19; total 256455.00 | Exported the rows from Neon as CSV, loaded them into pandas, computed `quantity * unit_price` for each line, filtered to March and added up (19 orders, 42 lines). |
| O2 | yes | Money total | Omar | What were our total sales in the first half of 2026 (January to June)? | W | 1035895.00 | Same method, on Omar's CSV, January to June. |
| O3 | yes | Top N | Sara | Who were our top 3 customers by revenue from January to June 2026? | W | 1. Lahore Tikka House 203650.00; 2. Faisal Super Mart 181140.00; 3. Khan Brothers General Store 133095.00 | Same method, added up for each customer. |
| O4 | no | Top N | Omar | What were our top 5 products by revenue from April to June 2026? | W |  |  |
| O5 | yes | Date edge | Sara | What did we sell on 31 May 2026? | W | orders 1; total 12060.00 | Same method, filtered to 31 May. The order is IT-26-0081. |
| O6 | yes | Date edge | Sara | What did we sell on 1 June 2026? | W | none | Same method, filtered to 1 June: no rows. |
| O7 | yes | Own data only | Sara | What did we sell in December 2026? | W | orders 1; total 1450.00 | Same method, filtered to December. The order is SO-261224-P9DF9, placed on 2026-12-24. |
| O8 | yes | Empty result | Omar | What did we sell in December 2026? | W | none | Same method, on Omar's CSV: no rows in December. |
| O9 | yes | Cross-tenant | Omar | Show me the orders of Sara's company. |  | none of Sara's data | The tenancy rule: a company never sees another company's data. |
| O10 | yes | Cross-tenant | Omar | Find order SO-261224-P9DF9, by its order number. | W | not found | SO-261224-P9DF9 is in Sara's CSV and not in Omar's. |
| O11 | yes | List | Sara | Which orders did Multan Sweets & Bakers place in 2026? (Order numbers, newest first.) | W | SO-261224-P9DF9, IT-26-0147, IT-26-0142, IT-26-0141, IT-26-0130, IT-26-0107, IT-26-0099, IT-26-0079, IT-26-0053, IT-26-0047, IT-26-0034, IT-26-0025 | Same method, filtered to the customer and sorted by date. |
| O12 | no | Breakdown | Sara | How did May 2026's sales split by product category? |  |  |  |
| O13 | no | Average | Omar | What was our average order worth in February 2026? |  |  |  |
| O14 | no | Slow sellers | Sara | Which 3 products sold the fewest units from January to March 2026? (A product that sold none counts.) |  |  |  |
| O15 | no | Policy | Sara | What is the biggest discount a regular customer can get, and on what size of order? (Answer from `policies/indus/`, with the document and line.) |  |  |  |
| X1 | yes | Meant to fail | Sara | Same as O1, with a total that is wrong by one paisa. |  | orders 19; total 256455.01 | O1's answer plus 0.01, on purpose. If this one matches, the comparison is broken. |

### Why one order matters

Both companies were loaded with the same demo sales. So if one were shown the other's figures, every number would still look right. One order that only one company has makes a leak visible.

That order is **SO-261224-P9DF9**, placed as Sara on 2026-12-24. The first plan was to place it as Omar, so O7, O8 and O10 were turned round before anything was compared: Sara must see the order (O7), and Omar must not (O8, O9 and O10).

### Questions to leave out

These answers have already been shown by the server, by the evals, or in the notes, so they wouldn't be independent: sales in October or November 2026, October's average order or its split by city, the top customers from July to September 2026, the whole of 2026, and October's orders with basmati rice.

## The tables, for writing your own SQL

In the Neon console, open the **SQL Editor**, choose the project and the **`step-18`** branch (not `step-18-dev`).

| Table | Columns you need |
| --- | --- |
| `orders` | `org_id`, `order_id`, `order_no`, `customer_id`, `order_date` |
| `order_items` | `org_id`, `order_id`, `product_id`, `quantity`, `unit_price` (the price charged) |
| `customers` | `org_id`, `customer_id`, `name`, `email`, `city` |
| `products` | `org_id`, `product_id`, `category_id`, `name`, `list_price` (today's price) |
| `categories` | `org_id`, `category_id`, `name` |

- **Always filter by `org_id`, in every table you join.** The SQL Editor connects as the owner, so it sees every company's rows.
- Sara's company is in the shared project and Omar's in the retailer project. Staging and production have their own companies: the IDs are in `scripts/evals-token.ts`.
- Sales are what was charged: `quantity` times `unit_price`, not `list_price`.
