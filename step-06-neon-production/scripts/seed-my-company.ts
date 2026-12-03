// Copies the demo company's sales (Indus Traders) into YOUR company, so the
// account you sign in with sees data when the tools ask Neon for it.
//
//   npm run db:seed -- <your company's ID>              (step-06-dev branch)
//   npm run db:seed:production -- <your company's ID>   (step-06, the deployed server's branch)
//
// Your company's ID is its Better Auth organization ID: the `whoami` tool
// shows it as companyId once you're connected. Like scripts/migrate.ts, this
// runs on your computer and connects as the owner, with DATABASE_URL from
// .dev.vars or, for production, .dev.vars.production.
//
// It copies the normalized tables and the flat spreadsheet (compare_designs
// needs both). Running it twice changes nothing: every insert skips rows the
// company already has, matched by their natural keys (a customer's email, a
// product's name, an order's number).
//
// This is a developer script, not a tool: the model can't run it, and it
// takes the company ID from you on the command line. No MCP tool ever takes
// a company ID as input.

import { Client } from "pg";
import { checkDatabaseUrl, describeDatabaseUrl } from "../src/db/url.ts";

const DEMO_COMPANY = "demo_indus_traders";
const COMPANY_ID = /^[A-Za-z0-9_-]{1,64}$/; // the same rule as the tenant_id domain

// $1 is the demo company, $2 is yours. Each statement copies one table,
// finding the new IDs in your company by name, email or order number.
const COPY_STEPS: { table: string; sql: string }[] = [
  {
    table: "staging.flat_sales",
    sql: `INSERT INTO staging.flat_sales
            (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city,
             product_name, category, unit_price, quantity, line_total)
          SELECT $2::text, row_no, order_no, order_date, customer_name, customer_email, customer_city,
                 product_name, category, unit_price, quantity, line_total
            FROM staging.flat_sales WHERE org_id = $1
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "categories",
    sql: `INSERT INTO categories (org_id, name)
          SELECT $2::text, name FROM categories WHERE org_id = $1 ORDER BY category_id
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "products",
    sql: `INSERT INTO products (org_id, category_id, name, list_price)
          SELECT $2::text, mine.category_id, p.name, p.list_price
            FROM products AS p
            JOIN categories AS demo ON demo.org_id = p.org_id AND demo.category_id = p.category_id
            JOIN categories AS mine ON mine.org_id = $2 AND mine.name = demo.name
           WHERE p.org_id = $1
           ORDER BY p.product_id
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "customers",
    sql: `INSERT INTO customers (org_id, name, email, city)
          SELECT $2::text, name, email, city FROM customers WHERE org_id = $1 ORDER BY customer_id
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "orders",
    sql: `INSERT INTO orders (org_id, order_no, customer_id, order_date)
          SELECT $2::text, o.order_no, mine.customer_id, o.order_date
            FROM orders AS o
            JOIN customers AS demo ON demo.org_id = o.org_id AND demo.customer_id = o.customer_id
            JOIN customers AS mine ON mine.org_id = $2 AND mine.email = demo.email
           WHERE o.org_id = $1
           ORDER BY o.order_id
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "order_items",
    sql: `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
          SELECT $2::text, my_order.order_id, my_product.product_id, i.quantity, i.unit_price
            FROM order_items AS i
            JOIN orders   AS o          ON o.org_id = i.org_id AND o.order_id = i.order_id
            JOIN products AS p          ON p.org_id = i.org_id AND p.product_id = i.product_id
            JOIN orders   AS my_order   ON my_order.org_id = $2 AND my_order.order_no = o.order_no
            JOIN products AS my_product ON my_product.org_id = $2 AND my_product.name = p.name
           WHERE i.org_id = $1
          ON CONFLICT DO NOTHING`,
  },
];

async function main(): Promise<void> {
  const target = process.argv[2];
  if (!target || !COMPANY_ID.test(target)) {
    throw new Error(
      "Give your company's ID: npm run db:seed -- <companyId>. The whoami tool shows it as companyId.",
    );
  }
  if (target.startsWith("demo_")) throw new Error(`${target} is a demo company. Give your own company's ID.`);

  const connectionString = checkDatabaseUrl(process.env.DATABASE_URL);
  console.log(`Database: ${describeDatabaseUrl(connectionString)}`);
  console.log(`Copying ${DEMO_COMPANY} into ${target}`);

  const db = new Client({ connectionString, connectionTimeoutMillis: 15_000 });
  await db.connect();
  try {
    // All or nothing: if any table fails, none of them is copied.
    await db.query("BEGIN");
    for (const step of COPY_STEPS) {
      const { rowCount } = await db.query(step.sql, [DEMO_COMPANY, target]);
      console.log(`  ${step.table.padEnd(20)} ${rowCount ?? 0} new row(s)`);
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await db.end();
  }
  console.log("Done. Rows your company already had were left as they were.");
}

main().catch((error: unknown) => {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
