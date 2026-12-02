**Live MCP URL:** _(added after the deploy in instruction 7)_

# Step 05 notes: from a messy spreadsheet to 3NF on Neon

Stockroom's customers kept their sales in a spreadsheet. This step loads that spreadsheet into Neon as it is, then normalizes it one form at a time, with one migration per form, until it becomes five tables that the MCP tools can answer from.

| Migration | What it does |
| --- | --- |
| [0001_staging_flat_sales.sql](db/migrations/0001_staging_flat_sales.sql) | Loads the flat spreadsheet into `staging.flat_sales` |
| [0002_first_normal_form.sql](db/migrations/0002_first_normal_form.sql) | 1NF: one value per cell → `staging.sales_1nf` |
| [0003_second_normal_form.sql](db/migrations/0003_second_normal_form.sql) | 2NF: no partial dependencies → `staging.orders_2nf`, `products_2nf`, `order_lines_2nf` |
| [0004_third_normal_form.sql](db/migrations/0004_third_normal_form.sql) | 3NF: no transitive dependencies → `customers`, `categories`, `products`, `orders`, `order_items` |

Each migration ends with a check that nothing was lost: per company, the same orders and the same revenue as the spreadsheet. If the check fails, Postgres undoes the whole migration.

The intermediate tables stay in the `staging` schema, so each step can still be inspected. The server uses only the five tables in `public` and the original `staging.flat_sales`, which `compare_designs` needs.

## The data

Two demo companies, from December 2025 to November 2026. Prices in rupees went up on 1 July 2026.

| Company (`org_id`) | Spreadsheet rows | Orders | Order lines after 1NF | Revenue |
| --- | --- | --- | --- | --- |
| `demo_indus_traders`: food and household distributor | 323 | 150 | 332 | Rs 2,202,180 |
| `demo_margalla_supplies`: stationery, Islamabad | 40 | 18 | 40 | Rs 396,600 |

`npm run db:seed -- <companyId>` copies Indus Traders into a real company. Mine is `deS3nwdh6AfYZrdVcXqXSUD86zG6RAcA`. This is a developer script, not a tool, so the model can't run it.

## The starting point: three anomalies

[db/demos/flat_sales_anomalies.sql](db/demos/flat_sales_anomalies.sql) shows each one. Its changes run inside `BEGIN … ROLLBACK`, so it never really changes the data.

- **Update anomaly.** A customer's email is copied onto 22 rows. Update only this month's rows and Madina Cash & Carry has two emails. It had already happened: Bismillah has two cities, Al-Noor has two spellings and Green Tea has two categories.
- **Insert anomaly.** A new customer can't be added before their first order, because `order_no` can't be null.
- **Delete anomaly.** Shalimar Banquet Hall had one order. Delete it, and every record that Shalimar exists is gone too.

## 1NF: one value per cell

**The rule.** Every cell holds one value, there are no repeating groups, and every row can be identified by a key.

**What broke it.**
- `product_name` on 6 phone-order rows: `'Sella Rice 5kg x2, Daal Masoor 1kg x2, Canola Oil 5L x5'`. That's a repeating group (a product and a quantity, repeated) inside one cell.
- `category` on the same rows is a list: `'Rice & Grains, Pulses, Cooking Oil'`.
- `unit_price` and `quantity` are empty on those rows.
- Nothing but `row_no`, the spreadsheet's row number, identifies a row.

**The migration.** `staging.sales_1nf` has one row per (order, product), and its primary key is `(org_id, order_no, product_name)`. The 6 cells are split into 15 rows, so 363 spreadsheet rows become 372.

**A lesson from the data.** The phone-order cells never recorded prices, so the migration takes each price from another sale of the same product. The obvious rule, "the last price charged before this order", gave wrong totals for the orders on 5 and 19 July: nobody had bought Mango Juice or Ghee at the new July price yet. The spreadsheet can't tell you when the price list changed, but the business can (1 July 2026). So the migration looks for a sale **in the same price period**, and its final check proves every split cell adds up to the original total.

## 2NF: every column depends on the whole key

**The rule.** The table is in 1NF, and every non-key column depends on the **whole** key, not just part of it.

**What broke it.** The key is `(org_id, order_no, product_name)`.

| Column | What it depends on | 2NF? |
| --- | --- | --- |
| `order_date`, `customer_name`, `customer_email`, `customer_city` | only `(org_id, order_no)` | ✗ part of the key |
| `category` | only `(org_id, product_name)` | ✗ part of the key |
| `quantity`, `unit_price`, `line_total` | the whole key | ✓ |

`unit_price` looks like a product fact, but it isn't. Basmati Rice sold for Rs 2,450 before 1 July and Rs 2,650 after, so the price on a line is what **that order** paid. The product gets its own `list_price`: today's price, the one a new order would use.

**The migration.** Three tables, one per kind of fact:
- `orders_2nf`, keyed `(org_id, order_no)`
- `products_2nf`, keyed `(org_id, product_name)`
- `order_lines_2nf`, keyed by all three, with foreign keys to the other two

**A decision normalizing forced.** A product row can hold only one category, so Green Tea had to choose between two. The rule is "the category on the most rows wins": `Tea & Beverages`, which is also on its newest row and where the other teas and drinks are.

## 3NF: nothing but the key

**The rule.** The table is in 2NF, and no non-key column depends on **another non-key column**.

**What broke it.**
- In `orders_2nf`, `customer_name` and `customer_city` depend on `customer_email`, which isn't the key. The chain `order_no → customer_email → name, city` is a **transitive dependency**. That's where Bismillah's two cities and Al-Noor's two spellings still lived.
- In `order_lines_2nf`, `line_total` depends on `unit_price` and `quantity`. It's arithmetic, so it was **dropped**, and queries compute `unit_price * quantity`.

**The migration.** The final tables in `public`, with customers in their own table. Categories get their own table too. Strictly, `product → category` isn't a 3NF violation, but a category is a fact of its own: stored once, able to exist before any product uses it, and renamed with one `UPDATE`. A half-finished rename across many rows is exactly how Green Tea got two categories.

**The last decisions normalizing forced.** These are one row per customer, so the copies had to be settled:
- **Name: the most common spelling wins.** `Al-Noor Traders` (20 rows) beats `Al Noor Traders` (14).
- **City: the most recent order wins.** A city can really change: Bismillah moved to Islamabad in August, and the October row that still said Rawalpindi was the missed update.

In a client project I'd confirm these rules with the client. Here they're written down in the migration, so anyone can see and question them.

## The copy we keep on purpose: `order_items.unit_price`

3NF says not to store what you can look up, and `unit_price` looks like a copy of `products.list_price`. It's kept deliberately, because it records **what the customer paid that day**. Basmati Rice is listed at Rs 2,650 today, but the order on 13 May 2026 paid Rs 2,450.

If order lines looked up `list_price` instead, the July price rise would have silently changed every old invoice and every past month's revenue. A test checks this: doubling a product's `list_price` leaves past revenue unchanged.

## The company in every key (book lesson 19.7)

Every table has `org_id`, the company from step 4's sign-in:
- **Primary keys** are `(org_id, <id>)`, for example `(org_id, order_id)`.
- **Foreign keys** include `org_id`, for example `orders (org_id, customer_id) → customers (org_id, customer_id)`. A row can only point at a row of the **same** company. When I tried to give a Margalla order an Indus Traders customer, Postgres refused it (`23503 foreign_key_violation`), whatever the application code might do.
- **UNIQUE rules are per company**, for example `UNIQUE (org_id, email)`. City Hostel Mess buys from both demo companies with the same email, and each company still has exactly one row for it.
- **`org_id` uses a domain**, `tenant_id`, a type with a rule attached: letters, digits, `_` or `-`, at most 64 characters.

## Constraints

| Kind | Examples |
| --- | --- |
| `NOT NULL` | Every column |
| `CHECK` | `quantity > 0 AND quantity <= 10000`; `unit_price >= 0`; `list_price >= 0`; `email = lower(email)` and looks like an address; names and cities not blank; order numbers like `IT-26-0052` |
| `UNIQUE` | `(org_id, email)` on customers; `(org_id, name)` on categories and products; `(org_id, order_no)` on orders |
| Foreign keys | Order lines → orders (`ON DELETE CASCADE`: an order's lines go with it); order lines → products (deleting a sold product is refused); orders → customers; products → categories |

## The anomalies, after 3NF

Each was rerun against the new tables, with the changes rolled back:
- **Update:** changing Madina's email is one row, and every order follows it.
- **Insert:** Hyderabad Mart is added with no order.
- **Delete:** deleting Shalimar's only order keeps Shalimar.

## ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "contains"
    products   ||--o{ order_items : "is sold as"

    categories {
        tenant_id org_id PK "company"
        bigint category_id PK
        text name UK "unique per company"
    }
    products {
        tenant_id org_id PK, FK "company"
        bigint product_id PK
        bigint category_id FK
        text name UK "unique per company"
        numeric list_price "today's price"
    }
    customers {
        tenant_id org_id PK "company"
        bigint customer_id PK
        text name
        text email UK "unique per company, lowercase"
        text city
    }
    orders {
        tenant_id org_id PK, FK "company"
        bigint order_id PK
        text order_no UK "unique per company"
        bigint customer_id FK
        date order_date
    }
    order_items {
        tenant_id org_id PK, FK "company"
        bigint order_id PK, FK
        bigint product_id PK, FK
        integer quantity "greater than 0"
        numeric unit_price "price paid: the copy on purpose"
    }
```

Every foreign key includes `org_id`. For example, `order_items (org_id, order_id) → orders (org_id, order_id)`.

## How to run it

```bash
npm run db:status                      # what has run, what is waiting (changes nothing)
npm run db:migrate                     # apply waiting migrations to step-05-dev
npm run db:seed -- <companyId>         # copy the demo data into a company
npm test                               # includes live checks against step-05-dev
```

## Known limits

- **No row-level security yet.** Only the queries' `WHERE org_id = $1` keeps companies apart, plus the composite foreign keys, which stop cross-company *references*. Step 6 adds row-level security and Hyperdrive.
- **The Worker connects as the owner role.** That's the step 5 design from the README; step 6 splits it into an owner role for migrations and a smaller role for the Worker.
- **A new connection for every tool call** (no pooling) until Hyperdrive in step 6.
- **`channel_binding=require` is ignored on Workers.** `pg` can't do channel binding over Cloudflare's sockets, so the connection relies on full certificate checks (`verify-full`).
- **The auth database (D1) is shared with step 4.**
