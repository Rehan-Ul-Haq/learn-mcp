// The ten business questions answer_business_question can answer.
//
// Each one is a fixed SQL query written and reviewed here, never SQL from the
// model. The model only picks a question by name and, optionally, a date range
// and a row limit. Those arrive as query PARAMETERS ($2, $3, $4), which
// Postgres treats as values, never as SQL, so they can't change what a query
// does.
//
// Every query uses the same four parameters, in the same order:
//   $1  the company (org_id), always from the verified token, never from input
//   $2  the first day to include (a date, or null for "from the beginning")
//   $3  the last day to include  (a date, or null for "up to the latest")
//   $4  the most rows to return
// Postgres insists on knowing every parameter's type, so each query mentions
// all four (most through the sales CTE below).
//
// Types are converted in SQL on purpose:
//   - dates become text (to_char), because pg would turn a `date` into a
//     JavaScript Date at local midnight, which can shift the day;
//   - counts become int and amounts float8, because pg returns bigint and
//     numeric as strings (they can be bigger than a JavaScript number). Our
//     totals are far below that limit, and these are answers, not ledgers.

export const QUESTION_NAMES = [
  "monthly_revenue",
  "top_products",
  "slow_products",
  "top_customers",
  "lapsed_customers",
  "repeat_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "price_changes",
] as const;

export type QuestionName = (typeof QUESTION_NAMES)[number];

export interface Question {
  title: string;
  // One line for the tool description, so the model can pick the right one.
  asks: string;
  // Ranked questions honour the caller's `limit`; the others return every row
  // (up to MAX_ROWS), because cutting them short would change the answer.
  ranked: boolean;
  sql: string;
}

export const MAX_ROWS = 60; // five years of months
export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 50;
// A customer is "lapsed" after this many days without an order.
export const LAPSED_AFTER_DAYS = 60;

// Every order line of THIS company inside the date range, with its total.
// Each question starts from here, so the company filter and the date filter
// are written once. Rows of other companies never enter the query.
const SALES = `
WITH sales AS (
  SELECT o.order_id, o.order_no, o.order_date, o.customer_id,
         i.product_id, i.quantity, i.unit_price,
         i.quantity * i.unit_price AS line_total
    FROM orders AS o
    JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
   WHERE o.org_id = $1
     AND ($2::date IS NULL OR o.order_date >= $2::date)
     AND ($3::date IS NULL OR o.order_date <= $3::date)
)`;

export const QUESTIONS: Record<QuestionName, Question> = {
  monthly_revenue: {
    title: "Revenue by month",
    asks: "revenue, orders and units for each month, oldest first",
    ranked: false,
    sql: `${SALES}
SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
       count(DISTINCT order_id)::int  AS orders,
       sum(quantity)::int             AS units,
       sum(line_total)::float8        AS revenue
  FROM sales
 GROUP BY 1
 ORDER BY 1
 LIMIT $4`,
  },

  top_products: {
    title: "Best-selling products",
    asks: "products ranked by revenue, with units sold and the number of orders",
    ranked: true,
    sql: `${SALES}
SELECT p.name AS product, c.name AS category,
       sum(s.quantity)::int           AS units,
       count(DISTINCT s.order_id)::int AS orders,
       sum(s.line_total)::float8      AS revenue
  FROM sales AS s
  JOIN products   AS p ON p.org_id = $1 AND p.product_id = s.product_id
  JOIN categories AS c ON c.org_id = $1 AND c.category_id = p.category_id
 GROUP BY p.product_id, p.name, c.name
 ORDER BY revenue DESC, product
 LIMIT $4`,
  },

  slow_products: {
    title: "Slowest-selling products",
    asks: "products ranked by fewest units sold, including products that never sold in the period",
    ranked: true,
    sql: `${SALES}
SELECT p.name AS product, c.name AS category,
       coalesce(sum(s.quantity), 0)::int       AS units,
       coalesce(sum(s.line_total), 0)::float8  AS revenue,
       to_char(max(s.order_date), 'YYYY-MM-DD') AS last_sold
  FROM products AS p
  JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
  LEFT JOIN sales AS s ON s.product_id = p.product_id
 WHERE p.org_id = $1
 GROUP BY p.product_id, p.name, c.name
 ORDER BY units, revenue, product
 LIMIT $4`,
  },

  top_customers: {
    title: "Best customers",
    asks: "customers ranked by revenue, with their city, number of orders and last order date",
    ranked: true,
    sql: `${SALES}
SELECT cu.name AS customer, cu.city,
       count(DISTINCT s.order_id)::int          AS orders,
       sum(s.line_total)::float8                AS revenue,
       to_char(max(s.order_date), 'YYYY-MM-DD') AS last_order
  FROM sales AS s
  JOIN customers AS cu ON cu.org_id = $1 AND cu.customer_id = s.customer_id
 GROUP BY cu.customer_id, cu.name, cu.city
 ORDER BY revenue DESC, customer
 LIMIT $4`,
  },

  lapsed_customers: {
    title: "Customers who stopped ordering",
    asks: `customers whose last order in the period was more than ${LAPSED_AFTER_DAYS} days before the period's latest order, longest gap first`,
    ranked: true,
    sql: `${SALES},
latest AS (SELECT max(order_date) AS as_of FROM sales)
SELECT cu.name AS customer, cu.city,
       to_char(max(s.order_date), 'YYYY-MM-DD')  AS last_order,
       (latest.as_of - max(s.order_date))::int    AS days_since_last_order,
       sum(s.line_total)::float8                  AS revenue,
       to_char(latest.as_of, 'YYYY-MM-DD')        AS as_of
  FROM sales AS s
  CROSS JOIN latest
  JOIN customers AS cu ON cu.org_id = $1 AND cu.customer_id = s.customer_id
 GROUP BY cu.customer_id, cu.name, cu.city, latest.as_of
HAVING latest.as_of - max(s.order_date) > ${LAPSED_AFTER_DAYS}
 ORDER BY days_since_last_order DESC, customer
 LIMIT $4`,
  },

  repeat_customers: {
    title: "One-time and repeat customers",
    asks: "how many customers ordered once versus more than once, and the revenue from each group",
    ranked: false,
    sql: `${SALES},
per_customer AS (
  SELECT customer_id, count(DISTINCT order_id) AS orders, sum(line_total) AS revenue
    FROM sales GROUP BY customer_id
)
SELECT CASE WHEN orders = 1 THEN 'one order' ELSE 'repeat (2+ orders)' END AS segment,
       count(*)::int              AS customers,
       sum(orders)::int           AS orders,
       sum(revenue)::float8       AS revenue,
       round(100 * sum(revenue) / sum(sum(revenue)) OVER (), 1)::float8 AS revenue_share_pct
  FROM per_customer
 GROUP BY 1
 ORDER BY 1
 LIMIT $4`,
  },

  revenue_by_category: {
    title: "Revenue by category",
    asks: "revenue and units for each product category, with its share of total revenue",
    ranked: false,
    sql: `${SALES}
SELECT c.name AS category,
       sum(s.quantity)::int       AS units,
       sum(s.line_total)::float8  AS revenue,
       round(100 * sum(s.line_total) / sum(sum(s.line_total)) OVER (), 1)::float8 AS revenue_share_pct
  FROM sales AS s
  JOIN products   AS p ON p.org_id = $1 AND p.product_id = s.product_id
  JOIN categories AS c ON c.org_id = $1 AND c.category_id = p.category_id
 GROUP BY c.category_id, c.name
 ORDER BY revenue DESC, category
 LIMIT $4`,
  },

  revenue_by_city: {
    title: "Revenue by city",
    asks: "revenue, customers and orders for each customer city",
    ranked: false,
    sql: `${SALES}
SELECT cu.city,
       count(DISTINCT s.customer_id)::int AS customers,
       count(DISTINCT s.order_id)::int    AS orders,
       sum(s.line_total)::float8          AS revenue
  FROM sales AS s
  JOIN customers AS cu ON cu.org_id = $1 AND cu.customer_id = s.customer_id
 GROUP BY cu.city
 ORDER BY revenue DESC, city
 LIMIT $4`,
  },

  average_order_value: {
    title: "Average order value",
    asks: "the number of orders, total revenue, average and largest order value for the period (one row)",
    ranked: false,
    sql: `${SALES},
per_order AS (SELECT order_id, sum(line_total) AS total FROM sales GROUP BY order_id)
SELECT count(*)::int                   AS orders,
       coalesce(sum(total), 0)::float8 AS revenue,
       round(avg(total), 2)::float8    AS average_order_value,
       max(total)::float8              AS largest_order
  FROM per_order
 LIMIT $4`,
  },

  price_changes: {
    title: "Price changes",
    asks: "products whose price changed: the first and last price paid in the period and today's list price",
    ranked: true,
    // Uses order_items.unit_price, the price paid on each order: the copy kept
    // on purpose. Without it, past prices would be lost the day list_price
    // changes.
    sql: `${SALES},
paid AS (
  SELECT product_id,
         (array_agg(unit_price ORDER BY order_date, order_no))[1]           AS first_price,
         (array_agg(unit_price ORDER BY order_date DESC, order_no DESC))[1] AS last_price
    FROM sales GROUP BY product_id
)
SELECT p.name AS product,
       paid.first_price::float8 AS first_price_paid,
       paid.last_price::float8  AS last_price_paid,
       p.list_price::float8     AS list_price_today,
       round(100 * (paid.last_price - paid.first_price) / nullif(paid.first_price, 0), 1)::float8 AS change_pct
  FROM paid
  JOIN products AS p ON p.org_id = $1 AND p.product_id = paid.product_id
 WHERE paid.first_price <> paid.last_price OR paid.last_price <> p.list_price
 ORDER BY abs(paid.last_price - paid.first_price) DESC, product
 LIMIT $4`,
  },
};
