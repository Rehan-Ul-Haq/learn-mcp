// The normalized schema on your step-06-dev branch keeps its promises.
// Needs the migrations applied there (npm run db:migrate). Every change these
// tests make runs inside a transaction that is always rolled back, so they
// never change your data.
//
// These check the schema itself (its keys and CHECK constraints), so they
// connect as the owner: the connector role the Worker uses isn't allowed the
// UPDATEs and DELETEs that prove the constraints hold.

import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { withOwnerDb } from "./helpers/db";

const INDUS = "demo_indus_traders";
const MARGALLA = "demo_margalla_supplies";

// Runs `work` in a transaction and always rolls it back.
function rolledBack<T>(work: (db: Client) => Promise<T>): Promise<T> {
  return withOwnerDb(async (db) => {
    await db.query("BEGIN");
    try {
      return await work(db);
    } finally {
      await db.query("ROLLBACK").catch(() => {});
    }
  });
}

// The Postgres error code a promise fails with (pg puts it on the error).
async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  return promise.then(
    () => undefined,
    (error: { code?: string }) => error.code,
  );
}

describe("the normalized tables match the spreadsheet", () => {
  it("has the same orders and revenue for each demo company", async () => {
    const rows = await withOwnerDb(async (db) => {
      const { rows } = await db.query<{ org_id: string; same: boolean }>(
        `SELECT f.org_id,
                (f.orders, f.revenue) = (n.orders, n.revenue) AS same
           FROM (SELECT org_id, count(DISTINCT order_no) AS orders, sum(line_total) AS revenue
                   FROM staging.flat_sales GROUP BY org_id) AS f
           JOIN (SELECT o.org_id, count(DISTINCT o.order_id) AS orders, sum(i.unit_price * i.quantity) AS revenue
                   FROM orders AS o JOIN order_items AS i USING (org_id, order_id) GROUP BY o.org_id) AS n
          USING (org_id)
          WHERE f.org_id IN ($1, $2)
          ORDER BY f.org_id`,
        [INDUS, MARGALLA],
      );
      return rows;
    });
    expect(rows).toEqual([
      { org_id: INDUS, same: true },
      { org_id: MARGALLA, same: true },
    ]);
  });

  it("keeps one city and one name per customer, decided by the cleaning rules", async () => {
    const rows = await withOwnerDb(async (db) => {
      const { rows } = await db.query(
        "SELECT name, city FROM customers WHERE org_id = $1 AND email = ANY($2) ORDER BY email",
        [INDUS, ["bismillah.kiryana@mail.example", "orders@alnoor.example"]],
      );
      return rows;
    });
    expect(rows).toEqual([
      { name: "Bismillah Kiryana Store", city: "Islamabad" }, // most recent order wins
      { name: "Al-Noor Traders", city: "Lahore" }, // most common spelling wins
    ]);
  });
});

describe("the company is in every key", () => {
  it("refuses an order that points at another company's customer", async () => {
    const code = await codeOf(
      rolledBack((db) =>
        db.query(
          `INSERT INTO orders (org_id, order_no, customer_id, order_date)
           SELECT $1::text, 'TEST-0001', customer_id, current_date
             FROM customers WHERE org_id = $2 LIMIT 1`,
          [MARGALLA, INDUS],
        ),
      ),
    );
    expect(code).toBe("23503"); // foreign_key_violation
  });

  it("refuses an order line that points at another company's product", async () => {
    const code = await codeOf(
      rolledBack((db) =>
        db.query(
          `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
           SELECT $1::text,
                  (SELECT order_id FROM orders WHERE org_id = $1 LIMIT 1),
                  (SELECT product_id FROM products WHERE org_id = $2 LIMIT 1),
                  1, 100`,
          [INDUS, MARGALLA],
        ),
      ),
    );
    expect(code).toBe("23503");
  });

  it("allows the same email in two companies, but not twice in one", async () => {
    const shared = await withOwnerDb(async (db) => {
      const { rows } = await db.query<{ org_id: string }>(
        "SELECT org_id FROM customers WHERE email = 'mess.manager@cityhostel.example' AND org_id IN ($1, $2) ORDER BY org_id",
        [INDUS, MARGALLA],
      );
      return rows.map((r) => r.org_id);
    });
    expect(shared).toEqual([INDUS, MARGALLA]);

    const code = await codeOf(
      rolledBack((db) =>
        db.query(
          "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Copy', 'mess.manager@cityhostel.example', 'Islamabad')",
          [INDUS],
        ),
      ),
    );
    expect(code).toBe("23505"); // unique_violation
  });
});

describe("constraints refuse bad data", () => {
  it.each([
    ["a zero quantity", "UPDATE order_items SET quantity = 0 WHERE org_id = $1"],
    ["a negative price", "UPDATE products SET list_price = -1 WHERE org_id = $1"],
    ["an uppercase email", "UPDATE customers SET email = upper(email) WHERE org_id = $1"],
    ["a blank customer name", "UPDATE customers SET name = '  ' WHERE org_id = $1"],
  ])("refuses %s", async (_label, sql) => {
    expect(await codeOf(rolledBack((db) => db.query(sql, [INDUS])))).toBe("23514"); // check_violation
  });

  it("refuses a malformed company ID", async () => {
    const code = await codeOf(
      rolledBack((db) =>
        db.query("INSERT INTO categories (org_id, name) VALUES ('bad id; with spaces', 'Test')"),
      ),
    );
    expect(code).toBe("23514");
  });
});

describe("the anomalies are gone", () => {
  it("keeps a customer when their only order is deleted (no delete anomaly)", async () => {
    const remaining = await rolledBack(async (db) => {
      await db.query(
        `DELETE FROM orders WHERE org_id = $1 AND customer_id =
           (SELECT customer_id FROM customers WHERE org_id = $1 AND email = 'bookings@shalimarbanquet.example')`,
        [INDUS],
      );
      const { rows } = await db.query(
        "SELECT name FROM customers WHERE org_id = $1 AND email = 'bookings@shalimarbanquet.example'",
        [INDUS],
      );
      return rows;
    });
    expect(remaining).toEqual([{ name: "Shalimar Banquet Hall" }]);
  });

  it("keeps past revenue when the list price changes (the copy on purpose)", async () => {
    const { before, after } = await rolledBack(async (db) => {
      const revenue = async () =>
        (
          await db.query<{ total: string }>(
            `SELECT sum(i.unit_price * i.quantity) AS total
               FROM order_items AS i JOIN products AS p USING (org_id, product_id)
              WHERE i.org_id = $1 AND p.name = 'Basmati Rice 5kg'`,
            [INDUS],
          )
        ).rows[0].total;
      const before = await revenue();
      await db.query("UPDATE products SET list_price = list_price * 2 WHERE org_id = $1 AND name = 'Basmati Rice 5kg'", [
        INDUS,
      ]);
      return { before, after: await revenue() };
    });
    expect(after).toBe(before);
  });
});
