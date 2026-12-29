// Fills one new company with sample data, for a demo or a test.
//
//   npm run db:seed -- <companyId> hardware
//   npm run db:seed -- <companyId> electronics
//   npm run db:seed -- <companyId> trial         for the client's trial
//   npm run db:seed:staging and db:seed:production do the same there
//
// Create the company first by signing in. The whoami tool shows its companyId.
//
// It runs on your computer as the database's owner, so it takes a company ID,
// which no tool of the server ever does. It only adds: a company that already
// has products, suppliers or orders is refused, so it can't mix invented stock
// with a customer's own.

import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { describeDatabaseUrl } from "../src/db/url.ts";
import { addDays, dayIn } from "../src/inventory/shared.ts";
import { ownerUrl } from "./owner-url.ts";
import { type Sample, type SampleName, SAMPLES } from "./seed-data.ts";

const ACTOR = "service:seed"; // not a person, so nobody's name is on invented work
const OPENING_DAYS_AGO = 60;

export async function seedCompany(db: Client, orgId: string, name: SampleName): Promise<void> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(orgId)) throw new Error("That isn't a company ID. Ask the app 'which company am I in?' to see it.");
  const sample: Sample = SAMPLES[name];
  await db.query("BEGIN");
  try {
    const { rows } = await db.query<{ used: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM products WHERE org_id = $1) OR EXISTS (SELECT 1 FROM suppliers WHERE org_id = $1)
           OR EXISTS (SELECT 1 FROM purchase_orders WHERE org_id = $1) AS used`,
      [orgId],
    );
    if (rows[0].used) throw new Error("This company already has products, suppliers or orders, so nothing was added.");
    await seed(db, orgId, sample);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

// One statement for each table, whatever the number of rows, because every
// statement is a round trip to Neon. The rows travel as JSON and find each other
// by name, code or order number, always inside this company.
async function seed(db: Client, orgId: string, sample: Sample): Promise<void> {
  const { currency, time_zone, approval_limit } = sample.settings;
  // Settings a manager already chose stay as they are.
  await db.query(`INSERT INTO company_settings (org_id, currency, time_zone, approval_limit) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [
    orgId, currency, time_zone, approval_limit,
  ]);
  const insert = (sql: string, rows: object[]) => db.query(sql, [orgId, JSON.stringify(rows)]);

  await insert(
    `INSERT INTO suppliers (org_id, name, email, phone, lead_time_days, payment_terms, notes)
     SELECT $1, name, email, phone, lead_time_days, payment_terms, notes
       FROM jsonb_to_recordset($2) AS r(name text, email text, phone text, lead_time_days int, payment_terms text, notes text)`,
    sample.suppliers,
  );
  await insert(
    `INSERT INTO products (org_id, code, name, category, unit, reorder_point, target_level)
     SELECT $1, code, name, category, unit, reorder_point, target_level
       FROM jsonb_to_recordset($2) AS r(code text, name text, category text, unit text, reorder_point int, target_level int)`,
    sample.products,
  );
  const prices = sample.products.flatMap((p) =>
    p.prices.map(([supplier, unit_cost, min_order, supplier_code], i) => ({ code: p.code, supplier, unit_cost, min_order, supplier_code, preferred: i === 0 })),
  );
  const PRICES = `jsonb_to_recordset($2) AS r(code text, supplier text, unit_cost numeric, min_order int, supplier_code text, preferred boolean)
       JOIN products AS p ON p.org_id = $1 AND p.code = r.code
       JOIN suppliers AS s ON s.org_id = $1 AND s.name = r.supplier`;
  await insert(
    `INSERT INTO supplier_products (org_id, supplier_id, product_id, unit_cost, min_order, supplier_code)
     SELECT $1, s.supplier_id, p.product_id, r.unit_cost, r.min_order, r.supplier_code FROM ${PRICES}`,
    prices,
  );
  await insert(
    `UPDATE products AS t SET preferred_supplier_id = found.supplier_id
       FROM (SELECT p.product_id, s.supplier_id FROM ${PRICES} WHERE r.preferred) AS found
      WHERE t.org_id = $1 AND t.product_id = found.product_id`,
    prices,
  );

  const today = dayIn(time_zone);
  const orders = sample.orders.map((o) => {
    const day = addDays(today, -o.raised);
    return {
      ...o,
      order_no: `PO-${day.slice(2).replaceAll("-", "")}-${o.suffix}`,
      day,
      status: o.cancelled ? "cancelled" : o.received ? "received" : o.sent !== undefined ? "sent" : o.approval ? "approved" : "awaiting_approval",
      due: o.expected === undefined ? null : addDays(today, -o.expected),
      arrived: o.received ? Math.min(...(o.deliveries ?? []).map((d) => d.daysAgo)) : null,
      cancelled_ago: o.cancelled?.daysAgo,
      cancel_reason: o.cancelled?.reason,
    };
  });
  await insert(
    `INSERT INTO purchase_orders (org_id, order_no, supplier_id, notes, raised_by, raised_on, raised_at, status,
            approval, approved_by, approved_at, sent_by, sent_at, expected_on, received_at, cancelled_by, cancelled_at, cancel_reason)
     SELECT $1, r.order_no, s.supplier_id, r.notes, '${ACTOR}', r.day, ${daysAgo("r.raised")}, r.status,
            r.approval, CASE WHEN r.approval = 'manager' THEN '${ACTOR}' END, CASE WHEN r.approval IS NOT NULL THEN ${daysAgo("r.raised")} END,
            CASE WHEN r.sent IS NOT NULL THEN '${ACTOR}' END, ${daysAgo("r.sent")}, r.due, ${daysAgo("r.arrived")},
            CASE WHEN r.cancelled_ago IS NOT NULL THEN '${ACTOR}' END, ${daysAgo("r.cancelled_ago")}, r.cancel_reason
       FROM jsonb_to_recordset($2) AS r(order_no text, supplier text, notes text, day date, raised int, status text, approval text, sent int,
                                        due date, arrived int, cancelled_ago int, cancel_reason text)
       JOIN suppliers AS s ON s.org_id = $1 AND s.name = r.supplier`,
    orders,
  );
  const lines = orders.flatMap((o) => o.lines.map(([code, quantity, unit_cost], i) => ({ order_no: o.order_no, line_no: i + 1, code, quantity, unit_cost })));
  const added = await insert(
    `INSERT INTO purchase_order_lines (org_id, order_id, line_no, product_id, quantity, unit_cost)
     SELECT $1, o.order_id, r.line_no, p.product_id, r.quantity, coalesce(r.unit_cost, sp.unit_cost)
       FROM jsonb_to_recordset($2) AS r(order_no text, line_no int, code text, quantity int, unit_cost numeric)
       JOIN purchase_orders AS o ON o.org_id = $1 AND o.order_no = r.order_no
       JOIN products AS p ON p.org_id = $1 AND p.code = r.code
       JOIN supplier_products AS sp ON sp.org_id = $1 AND sp.supplier_id = o.supplier_id AND sp.product_id = p.product_id`,
    lines,
  );
  if (added.rowCount !== lines.length) throw new Error("The sample data orders a product its supplier doesn't sell.");

  const signed = { sold: -1, used: -1, returned: 1 };
  const movements = [
    ...sample.products.map((p) => ({ code: p.code, kind: "counted", quantity: p.opening, days: OPENING_DAYS_AGO, reason: "Opening count" })),
    ...sample.movements.map(([code, kind, quantity, days, reason]) => ({ code, kind, quantity: signed[kind] * quantity, days, reason })),
    ...orders.flatMap((o) =>
      (o.deliveries ?? []).flatMap((d) => d.items.map(([code, quantity]) => ({ code, kind: "received", quantity, days: d.daysAgo, order_no: o.order_no, ref: d.ref }))),
    ),
  ];
  const moved = await insert(
    `INSERT INTO stock_movements (org_id, product_id, kind, quantity, reason, moved_by, moved_at, order_id, line_no, delivery_ref)
     SELECT $1, p.product_id, r.kind, r.quantity, r.reason, '${ACTOR}', ${daysAgo("r.days")}, l.order_id, l.line_no, r.ref
       FROM jsonb_to_recordset($2) AS r(code text, kind text, quantity int, days int, reason text, order_no text, ref text)
       JOIN products AS p ON p.org_id = $1 AND p.code = r.code
       LEFT JOIN purchase_orders AS o ON o.org_id = $1 AND o.order_no = r.order_no
       LEFT JOIN purchase_order_lines AS l ON l.org_id = $1 AND l.order_id = o.order_id AND l.product_id = p.product_id
      ORDER BY r.days DESC`, // oldest first, as they would really have been added
    movements,
  );
  if (moved.rowCount !== movements.length) throw new Error("The sample data moves a product it doesn't have.");
}

const daysAgo = (days: string) => `now() - make_interval(days => ${days})`;

async function main(): Promise<void> {
  const [orgId, name] = process.argv.slice(2);
  if (!orgId || !name || !Object.hasOwn(SAMPLES, name)) {
    throw new Error(`Use: npm run db:seed -- <companyId> <${Object.keys(SAMPLES).join(" or ")}>`);
  }
  const url = ownerUrl();
  console.log(describeDatabaseUrl(url));
  const db = new Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
  await db.connect();
  try {
    await seedCompany(db, orgId, name as SampleName);
    const { products, suppliers, orders } = SAMPLES[name as SampleName];
    console.log(`✓ Added ${products.length} products, ${suppliers.length} suppliers and ${orders.length} purchase orders.`);
  } finally {
    await db.end();
  }
}

// Only when it is run as a script; the tests import seedCompany.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
