// The questions compare_designs can ask of both designs: the original
// spreadsheet (staging.flat_sales) and the normalized tables.
//
// Each comparison is two fixed queries, written and reviewed here, that answer
// the same question. Both return rows of (key, value), so the tool can line
// them up by key and report where the designs disagree. The only parameter is
// $1, the company from the verified token.

export const COMPARISON_NAMES = [
  "customer_names",
  "customer_cities",
  "product_categories",
  "units_by_product",
  "monthly_revenue",
] as const;

export type ComparisonName = (typeof COMPARISON_NAMES)[number];

export const ANOMALY_KINDS = ["update anomaly", "first normal form violation", "derived data (third normal form)"] as const;

export interface Comparison {
  title: string;
  // The question both queries answer, and what the key column is.
  asks: string;
  keyLabel: string;
  flatSql: string;
  normalizedSql: string;
  // What the differences (or the lack of them) show about the two designs.
  anomalies: { kind: (typeof ANOMALY_KINDS)[number]; explanation: string }[];
}

// Several values from the spreadsheet are joined with " | ", not a comma,
// because some spreadsheet cells already contain commas (the phone orders
// that list several products in one cell).
export const COMPARISONS: Record<ComparisonName, Comparison> = {
  customer_names: {
    title: "Each customer's name",
    asks: "What is each customer called? (one row per customer email)",
    keyLabel: "customer email",
    flatSql: `
SELECT lower(customer_email) AS key,
       string_agg(DISTINCT customer_name, ' | ' ORDER BY customer_name) AS value
  FROM staging.flat_sales
 WHERE org_id = $1
 GROUP BY 1`,
    normalizedSql: `
SELECT email AS key, name AS value
  FROM customers
 WHERE org_id = $1`,
    anomalies: [
      {
        kind: "update anomaly",
        explanation:
          "The spreadsheet copies the customer's name onto every order line. When a spelling was corrected on some rows " +
          "and not others, one customer ended up with two names. The normalized design stores the name once, in customers; " +
          "migration 0004 kept the spelling used on the most rows.",
      },
    ],
  },

  customer_cities: {
    title: "Each customer's city",
    asks: "Which city is each customer in? (one row per customer email)",
    keyLabel: "customer email",
    flatSql: `
SELECT lower(customer_email) AS key,
       string_agg(DISTINCT customer_city, ' | ' ORDER BY customer_city) AS value
  FROM staging.flat_sales
 WHERE org_id = $1
 GROUP BY 1`,
    normalizedSql: `
SELECT email AS key, city AS value
  FROM customers
 WHERE org_id = $1`,
    anomalies: [
      {
        kind: "update anomaly",
        explanation:
          "The spreadsheet copies the customer's city onto every order line. When a customer moved and only some rows " +
          "were updated, the spreadsheet gave them two cities and no way to tell which is right. The normalized design " +
          "stores the city once, in customers; migration 0004 kept the city on the customer's most recent order.",
      },
    ],
  },

  product_categories: {
    title: "Each product's category",
    asks: "Which category is each product in? (one row per product name)",
    keyLabel: "product name",
    flatSql: `
SELECT product_name AS key,
       string_agg(DISTINCT category, ' | ' ORDER BY category) AS value
  FROM staging.flat_sales
 WHERE org_id = $1
 GROUP BY 1`,
    normalizedSql: `
SELECT p.name AS key, c.name AS value
  FROM products AS p
  JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
 WHERE p.org_id = $1`,
    anomalies: [
      {
        kind: "update anomaly",
        explanation:
          "The spreadsheet copies the category onto every line that sells the product, so a half-finished rename gave a " +
          "product two categories. In the normalized design a product has exactly one category_id, and each category " +
          "name is stored once, in categories.",
      },
      {
        kind: "first normal form violation",
        explanation:
          // A made-up example on purpose: this text goes to every company, so
          // it must not name one company's real products (the data matrix
          // in test/data-matrix.test.ts caught the earlier example doing so).
          "Keys that list several products (for example 'Product A x2, Product B x1') are spreadsheet cells " +
          "holding more than one value. The spreadsheet treats each such cell as a product of its own; migration 0002 split them.",
      },
    ],
  },

  units_by_product: {
    title: "Units sold per product",
    asks: "How many units of each product were sold? (one row per product name)",
    keyLabel: "product name",
    flatSql: `
SELECT product_name AS key, sum(quantity)::int AS value
  FROM staging.flat_sales
 WHERE org_id = $1
 GROUP BY 1`,
    normalizedSql: `
SELECT p.name AS key, sum(i.quantity)::int AS value
  FROM order_items AS i
  JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
 WHERE i.org_id = $1
 GROUP BY p.name`,
    anomalies: [
      {
        kind: "first normal form violation",
        explanation:
          "A few phone orders put several products and their quantities in one text cell, with the quantity column empty. " +
          "SQL can't add up numbers hidden inside text, so those units are missing from the spreadsheet's totals and the " +
          "cells show up as 'products' with no units. The normalized design has one order_items row per product, so every unit counts.",
      },
    ],
  },

  monthly_revenue: {
    title: "Revenue per month",
    asks: "How much revenue was there each month? (one row per month, YYYY-MM)",
    keyLabel: "month",
    flatSql: `
SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS key,
       sum(line_total)::float8 AS value
  FROM staging.flat_sales
 WHERE org_id = $1
 GROUP BY 1`,
    normalizedSql: `
SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS key,
       sum(i.quantity * i.unit_price)::float8 AS value
  FROM orders AS o
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
 WHERE o.org_id = $1
 GROUP BY 1`,
    anomalies: [
      {
        kind: "derived data (third normal form)",
        explanation:
          "Here the two designs should agree: the spreadsheet stored a line_total on every row, even on the cells that " +
          "list several products, and normalizing kept every rupee. The difference is how: the spreadsheet stores a " +
          "number it could compute (line_total), which can drift from price times quantity; the normalized design " +
          "computes unit_price * quantity every time. Any difference here would mean data was lost.",
      },
    ],
  },
};

export type Value = string | number | null;
export type Status = "same" | "different" | "only_in_spreadsheet" | "only_in_normalized";

export interface Difference {
  key: string;
  spreadsheet: Value;
  normalized: Value;
  status: Exclude<Status, "same">;
}

// Lines up the two answers by key. Kept separate from the database so it can
// be tested on its own.
export function diffRows(
  spreadsheet: { key: string; value: Value }[],
  normalized: { key: string; value: Value }[],
): { compared: number; counts: Record<Status, number>; differences: Difference[] } {
  const left = new Map(spreadsheet.map((r) => [r.key, r.value]));
  const right = new Map(normalized.map((r) => [r.key, r.value]));
  const keys = [...new Set([...left.keys(), ...right.keys()])].sort();

  const counts: Record<Status, number> = { same: 0, different: 0, only_in_spreadsheet: 0, only_in_normalized: 0 };
  const differences: Difference[] = [];
  for (const key of keys) {
    const status: Status = !right.has(key)
      ? "only_in_spreadsheet"
      : !left.has(key)
        ? "only_in_normalized"
        : left.get(key) === right.get(key)
          ? "same"
          : "different";
    counts[status] += 1;
    if (status !== "same") {
      differences.push({ key, spreadsheet: left.get(key) ?? null, normalized: right.get(key) ?? null, status });
    }
  }
  return { compared: keys.length, counts, differences };
}
