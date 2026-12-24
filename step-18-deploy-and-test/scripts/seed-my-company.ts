// Copies the demo company's sales (Indus Traders) into YOUR company, so the
// account you sign in with sees data when the tools ask Neon for it.
//
//   npm run db:seed -- <your company's ID>              (step-18-dev branch)
//   npm run db:seed:staging -- <your company's ID>      (step-18-staging)
//   npm run db:seed:production -- <your company's ID>   (step-18, the deployed server's branch)
//
// Your company's ID is its Better Auth organization ID: the `whoami` tool
// shows it as companyId once you're connected. Like scripts/migrate.ts, this
// runs on your computer and connects as the owner, with DATABASE_URL from
// .dev.vars or, for production, .dev.vars.production.
//
// It copies the normalized tables and the flat spreadsheet (describe_schema
// shows both). Running it twice changes nothing: every insert skips rows the
// company already has, matched by their natural keys (a customer's email, a
// product's name, an order's number).
//
// For a company with its own database, name the database as well:
//   npm run db:seed -- <companyId> HYPERDRIVE_RETAILER
// The migrations put the demo companies' sales into every database. In a
// dedicated one, this script then deletes them, and refuses to finish if the
// database holds any other company's rows.
//
// This is a developer script, not a tool: the model can't run it, and it
// takes the company ID from you on the command line. No MCP tool ever takes
// a company ID as input.

import { Client } from "pg";
import { SHARED_DATABASE } from "../src/db/databases.ts";
import { describeDatabaseUrl } from "../src/db/url.ts";
import { databaseArgument, ownerUrl } from "./owner-url.ts";

// A third argument picks the other demo company, so two test companies can
// have different sales: npm run db:seed -- <companyId> HYPERDRIVE demo_margalla_supplies
const DEMO_COMPANIES = ["demo_indus_traders", "demo_margalla_supplies"];
const DEMO_COMPANY = process.argv[4] ?? DEMO_COMPANIES[0];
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
    // The description is copied, its embedding isn't: npm run embed makes that.
    sql: `INSERT INTO products (org_id, category_id, name, list_price, description)
          SELECT $2::text, mine.category_id, p.name, p.list_price, p.description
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

// Children before parents, so foreign keys never block a delete.
const TENANT_TABLES = [
  "order_import_rows", "order_imports", "policy_passages", "policy_documents", "company_playbook", "company_settings", "order_items", "orders", "products", "categories", "customers",
  "staging.order_lines_2nf", "staging.orders_2nf", "staging.products_2nf", "staging.sales_1nf", "staging.flat_sales",
];

// Leaves only `company` in a dedicated database. It deletes demo companies
// and nothing else: a real company's rows here mean the wrong database or the
// wrong ID, so it stops, and the caller's transaction undoes everything.
async function keepOnly(db: Client, company: string): Promise<void> {
  for (const table of TENANT_TABLES) await db.query(`DELETE FROM ${table} WHERE org_id LIKE 'demo\\_%'`);
  for (const table of TENANT_TABLES) {
    const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id <> $1`, [company]);
    if (rows[0].n > 0) throw new Error(`${table} holds another company's rows. Nothing was changed: check the company ID and the database.`);
  }
  console.log("  Demo companies deleted. Only this company's rows remain.");
}

async function main(): Promise<void> {
  const target = process.argv[2];
  if (!target || !COMPANY_ID.test(target)) {
    throw new Error(
      "Give your company's ID: npm run db:seed -- <companyId>. The whoami tool shows it as companyId.",
    );
  }
  if (!DEMO_COMPANIES.includes(DEMO_COMPANY)) throw new Error(`Copy from one of: ${DEMO_COMPANIES.join(", ")}`);
  if (target.startsWith("demo_")) throw new Error(`${target} is a demo company. Give your own company's ID.`);

  const database = databaseArgument(process.argv[3]);
  const connectionString = ownerUrl(database);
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
    if (database !== SHARED_DATABASE) await keepOnly(db, target);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await db.end();
  }
  console.log("Done. Rows your company already had were left as they were.");
  if (database !== SHARED_DATABASE) {
    console.log("\nTo route this company here, run this with the ID of AUTH_DB from cloudflare.config.ts");
    console.log("(without --local for the deployed server):");
    console.log(
      `npx cf d1 query <AUTH_DB id> --local --sql "INSERT INTO tenants VALUES ('${target}', 'enterprise', '${database}')"`,
    );
  }
}

main().catch((error: unknown) => {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
