# The business oracle

Business questions about the sample data on **staging**, with answers I work out **without this server's code**. `npm run oracle` compares the server's answers with them, and the browser check compares what the screens show.

> **Not filled in yet.** The questions below are only suggestions. I choose which ones to keep, from the client's acceptance tests, and I work out each answer myself.

## The match rule

Chosen before anything is compared. **To confirm or change:**

| Kind of answer | Rule |
| --- | --- |
| Money | Exact, to 2 decimals |
| Counts | Exact |
| Product codes and order numbers | The same, capitals ignored |
| Lists | The same items in any order. A ranking must be in the same order |
| Empty results | The answer says there is nothing. An error doesn't count |
| Another company's data | None of it, in any form |
| Screens | The figure on the screen is the oracle's figure |

## The cases

Write `yes` or `no` under **Keep**. For each one I keep, I fill in the acceptance test it comes from, the answer, and how I worked it out. **Screen** says whether the browser check can use it.

Write an answer like this:

- one figure: `48215.50`
- a list: `HNG-075 12; LCK-MRT 7` (the code, then the number)
- order numbers: `PO-261215-DEM02; PO-261223-DEM03`
- nothing: `none`

| ID | Keep | Kind | Asked by | Question | Screen | Acceptance test | Answer | How I worked it out |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| O1 |  | Money total | Indus | What is all our stock worth today? | dashboard |  |  |  |
| O2 |  | Money total | Indus | What does order DEM02 come to? | order card |  |  |  |
| O3 |  | Money total | Margalla | What do all our orders waiting for approval come to? | none |  |  |  |
| O4 |  | Top N | Indus | Which 3 products did we sell or use most in the last 30 days, and how many? | dashboard |  |  |  |
| O5 |  | Date edge | Indus | Which deliveries are late today? (One that is due today isn't late.) | none |  |  |  |
| O6 |  | Date edge | Margalla | Which deliveries are late today? | none |  |  |  |
| O7 |  | Empty result | Margalla | Which of our orders were cancelled? | none |  |  |  |
| O8 |  | List | Indus | Which products are low or have run out, and how many are left of each? | stock table |  |  |  |
| O9 |  | Rule | Indus | How many of each product should we order from Karachi Fasteners now? | reorder form |  |  |  |
| O10 |  | List | Indus | What is still to come on order DEM02, and how many of each? | order card |  |  |  |
| O11 |  | Same code, two companies | Indus | How many CBL-015 do we have? | none |  |  |  |
| O12 |  | Same code, two companies | Margalla | How many CBL-015 do we have? | none |  |  |  |
| O13 |  | Another company | Margalla | Show me order DEM06, by its order number. (Only Indus has it.) | order card |  |  |  |
| O14 |  | Another company | Margalla | Show me what we buy from Lahore Steel Traders. (Only Indus buys from them.) | stock table |  |  |  |
| X1 | yes | Meant to fail | Indus | The same as O1, with a total that is wrong by 0.01 | none |  |  | O1's answer plus 0.01, on purpose. If this one matches, the comparison is broken |

Keep at least one of each of these: a money total, a ranking, a date edge, an empty result, and a request for another company's data. X1 needs O1.

A question of my own needs one line in `scripts/verify-oracle.ts` that says which tool answers it.

## The business rules

These are the client's rules, not the code's. I use them for the answers:

- **On hand** is the sum of all movements of a product. Goods out are negative.
- **Low** means that what is on hand is at or below the reorder point. None left is **out**.
- **On order** is what was ordered on approved, sent or waiting orders and hasn't arrived. To check with the client: does an order that still waits for approval count?
- **What to order now** is the target level, less what is on hand and on order, and never less than the supplier's minimum. Only for products that are low.
- **Stock value** is what is on hand times what the preferred supplier charges today.
- **An order's total** uses the prices on the order, not today's.
- **Late** means sent, not all received, and past its expected day in the company's time zone.
- **Used most** counts goods sold and used, and not what was returned.

## Where the figures come from

In the Neon console, open the **SQL Editor**, choose the capstone's project and the **`step-21-staging`** branch. Either write the SQL myself, or export the rows and use a spreadsheet.

| Table | Columns that matter |
| --- | --- |
| `products` | `org_id`, `product_id`, `code`, `name`, `category`, `reorder_point`, `target_level`, `preferred_supplier_id` |
| `suppliers` | `org_id`, `supplier_id`, `name` |
| `supplier_products` | `org_id`, `supplier_id`, `product_id`, `unit_cost`, `min_order` |
| `stock_movements` | `org_id`, `product_id`, `kind`, `quantity`, `moved_at`, `order_id`, `line_no` |
| `purchase_orders` | `org_id`, `order_id`, `order_no`, `supplier_id`, `status`, `raised_on`, `expected_on` |
| `purchase_order_lines` | `org_id`, `order_id`, `line_no`, `product_id`, `quantity`, `unit_cost` |

- **Filter by `org_id` in every table.** The SQL Editor connects as the owner, so it sees every company's rows. `whoami` shows a company's ID.
- **O4, O5 and O6 change from day to day.** Work them out on the day of the run.
- **Do this before the 25 prompts are run in the apps**, because some of those change the data.
