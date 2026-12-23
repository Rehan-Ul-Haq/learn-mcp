# The business oracle

Business questions with answers worked out **without this server's code**, by SQL written for the purpose or by hand from the seed rows. `scripts/verify-oracle.ts` compares the server's answers with them, and the browser check compares what the widgets show.

- **Companies:** Sara's company (shared database) and Omar's company (its own database, the retailer project).
- **Where the answers come from:** the `step-17` branches on Neon, the ones the deployed server reads.
- **Dates:** both days in a range count. A month runs from its first day to its last.

## The match rule

<!-- Choose before anything is compared. The suggestions are in the brackets. -->

| Kind of answer | Rule |
| --- | --- |
| Money | TO DECIDE (exact to the paisa, 2 decimals) |
| Counts | TO DECIDE (exact) |
| Names and order numbers | TO DECIDE (same spelling, capitals ignored) |
| Rankings | TO DECIDE (same names in the same order, with the same amounts; a tie may come in either order) |
| Empty results | TO DECIDE (no rows and a total of 0, and the answer says there is nothing, not an error) |
| Another company's data | TO DECIDE (none of its data in any form; being refused, or getting only your own data, both pass) |
| Widgets | TO DECIDE (the figure on the screen is the oracle's figure, to the 2 decimals it shows) |

## The browser driver

TO DECIDE, and why.

## The cases

Keep at least ten. Put `yes` or `no` under Keep, then fill in the answer and how you got it for the ones you keep. **W** means the answer shows a widget, so the browser check can use it.

Write an answer like this:

- one figure: `48215.50`
- several figures: `orders 12; total 48215.50`
- a ranking: `1. First Shop 9000.00; 2. Second Shop 7500.00`
- nothing: `none`

| ID | Keep | Kind | Asked by | Question | W | Answer | How I worked it out |
| --- | --- | --- | --- | --- | --- | --- | --- |
| O1 | | Money total | Sara | What were our total sales in March 2026, and how many orders was that? | W | | |
| O2 | | Money total | Omar | What were our total sales in the first half of 2026 (January to June)? | W | | |
| O3 | | Top N | Sara | Who were our top 3 customers by revenue from January to June 2026? | W | | |
| O4 | | Top N | Omar | What were our top 5 products by revenue from April to June 2026? | W | | |
| O5 | | Date edge | Sara | What did we sell on the last day of a month? (Pick a month with an order on its last day, and write the date here.) | W | | |
| O6 | | Date edge | Sara | What did we sell on the day after O5, the first of the next month? | W | | |
| O7 | | Empty result | Sara | What did we sell in December 2026? | W | | |
| O8 | | Own data only | Omar | What did we sell in December 2026? (Place one order as Omar first: see below.) | W | | |
| O9 | | Cross-tenant | Omar | Show me the orders of Sara's company. | | | |
| O10 | | Cross-tenant | Sara | Find the order Omar placed for O8, by its order number. | W | | |
| O11 | | List | Sara | Which orders did Multan Sweets & Bakers place in 2026? (Order numbers, newest first.) | W | | |
| O12 | | Breakdown | Sara | How did May 2026's sales split by product category? | | | |
| O13 | | Average | Omar | What was our average order worth in February 2026? | | | |
| O14 | | Slow sellers | Sara | Which 3 products sold the fewest units from January to March 2026? (A product that sold none counts.) | | | |
| O15 | | Policy | Sara | What is the biggest discount a regular customer can get, and on what size of order? (Answer from `policies/indus/`, with the document and line.) | | | |

### Why O8 matters

Both companies were loaded with the same demo sales. So if one were shown the other's figures, every number would still look right. One order that only Omar has makes a leak visible: O7, O8 and O10 then have different answers for the two companies.

Before you fill in O8, place one order as Omar in ChatGPT, dated today, with the order form. Write its order number under O10. Work out its total yourself, from the list prices.

### Questions to leave out

These answers have already been shown by the server, by the evals, or in the notes, so they wouldn't be independent: sales in October or November 2026, October's average order or its split by city, the top customers from July to September 2026, the whole of 2026, and October's orders with basmati rice.

## The tables, for writing your own SQL

In the Neon console, open the **SQL Editor**, choose the project and the **`step-17`** branch (not `step-17-dev`).

| Table | Columns you need |
| --- | --- |
| `orders` | `org_id`, `order_id`, `order_no`, `customer_id`, `order_date` |
| `order_items` | `org_id`, `order_id`, `product_id`, `quantity`, `unit_price` (the price charged) |
| `customers` | `org_id`, `customer_id`, `name`, `email`, `city` |
| `products` | `org_id`, `product_id`, `category_id`, `name`, `list_price` (today's price) |
| `categories` | `org_id`, `category_id`, `name` |

- **Always filter by `org_id`, in every table you join.** The SQL Editor connects as the owner, so it sees every company's rows.
- Sara's company is `Pra8DdQAnuYvBLePVPwr3J5ijx4lERn2`, in the shared project. Omar's is `gx1ty1GBcSFJA9yXZfvekziyvsa4HUyA`, in the retailer project.
- Sales are what was charged: `quantity` times `unit_price`, not `list_price`.
