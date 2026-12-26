// The queue consumer, driven directly: the messages bulk_import_orders would
// send, handed to the Worker's queue() handler (or to importMessage) as
// Cloudflare would deliver them, against your step-20-dev branch.
//
// Calling the consumer by hand, instead of waiting for the local queue, lets
// each test deliver a message exactly when and how often it wants: twice,
// twice at once, after the user was removed, or to the dead-letter queue.
//
// It writes, so it works in two throwaway companies of its own (A and B),
// each with the same tiny catalogue, made as the owner before the tests and
// deleted after them. Each test signs up its own admin, so a removal or a
// demotion in one test can't change another.

import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db/tenant";
import { importMessage } from "../src/imports/consumer";
import type { ImportOrder, ImportRow, OrderImportMessage } from "../src/imports/messages";
import { INSERT_IMPORT_SQL } from "../src/imports/store";
import worker from "../src/index";
import { namesFor } from "../src/names";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { addMember, Browser, signUp } from "./helpers/oauth";

const { importQueue: IMPORT_QUEUE, importDeadLetters: DEAD_LETTER_QUEUE } = namesFor(env.WORKER_NAME);

const suffix = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);
const COMPANY_A = `test_import_a_${suffix()}`;
const COMPANY_B = `test_import_b_${suffix()}`;
const SHARED = "HYPERDRIVE";
const RETAILER = { orgId: "retailer_test", database: "HYPERDRIVE_RETAILER" };

// ---- building imports and messages -----------------------------------------

// One CSV row. Defaults make a good line for the test catalogue.
function line(rowNo: number, product: string, over: Partial<Omit<ImportRow, "rowNo" | "product">> = {}): ImportRow {
  return { rowNo, orderDate: "2024-06-15", customer: "buyer@testmart.example", product, quantity: "2", ...over };
}
const order = (orderRef: string, ...rows: ImportRow[]): ImportOrder => ({ orderRef, rows });

function message(
  tenant: { orgId: string; userId: string },
  importId: string,
  batchNo: number,
  orders: ImportOrder[],
): OrderImportMessage {
  return { v: 1, tenant: { ...tenant, requestId: `test-${importId}` }, importId, planRank: 0, batchNo, orders };
}

// Records the import the way bulk_import_orders does, before any message.
async function startImport(
  company: { orgId: string; database: string },
  userId: string,
  batches: ImportOrder[][],
): Promise<string> {
  const importId = crypto.randomUUID();
  const orders = batches.flat();
  const rows = orders.reduce((n, o) => n + o.rows.length, 0);
  await forTenant(company, (db) => db.query(INSERT_IMPORT_SQL, [company.orgId, importId, userId, `test-${importId}`, rows, orders.length]), {
    write: true,
  });
  return importId;
}

// A brand-new user who is an admin of each company given.
async function newAdmin(...orgIds: string[]): Promise<string> {
  const userId = await signUp(new Browser(), `importer-${crypto.randomUUID()}@example.com`);
  for (const orgId of orgIds) await addMember(orgId, userId, "admin");
  return userId;
}

// Hands messages to the Worker's own queue() handler, as Cloudflare would,
// and returns which were acked and which retried.
async function deliver(queue: string, bodies: unknown[], attempts = 1) {
  const batch = createMessageBatch(
    queue,
    bodies.map((body, i) => ({ id: `msg-${i}`, timestamp: Date.now(), attempts, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  return getQueueResult(batch, ctx);
}

// ---- reading what was written, as the owner -------------------------------

type RowRecord = {
  row_no: number;
  order_ref: string;
  status: string;
  order_no: string | null;
  problem: string | null; // the kind of failure, counted by get_import_status (migration 0013)
  reason: string | null;
};

async function recordedRows(orgId: string, importId: string): Promise<RowRecord[]> {
  return withOwnerDb(async (db) => {
    const { rows } = await db.query<RowRecord>(
      `SELECT row_no, order_ref, status, order_no, problem, reason FROM order_import_rows
        WHERE org_id = $1 AND import_id = $2 ORDER BY row_no`,
      [orgId, importId],
    );
    return rows;
  });
}

async function importStatus(orgId: string, importId: string) {
  return withOwnerDb(async (db) => {
    const { rows } = await db.query<{ status: string; status_reason: string | null }>(
      "SELECT status, status_reason FROM order_imports WHERE org_id = $1 AND import_id = $2",
      [orgId, importId],
    );
    return rows[0];
  });
}

// Every order of a company, with its customer, date and lines.
async function ordersOf(orgId: string): Promise<{ order_no: string; customer: string; day: string; lines: string }[]> {
  return withOwnerDb(async (db) => {
    const { rows } = await db.query(
      `SELECT o.order_no, c.email AS customer, to_char(o.order_date, 'YYYY-MM-DD') AS day,
              string_agg(p.name || ' x' || i.quantity || ' @' || i.unit_price::float8, ', ' ORDER BY p.name) AS lines
         FROM orders AS o
         JOIN customers AS c USING (org_id, customer_id)
         JOIN order_items AS i USING (org_id, order_id)
         JOIN products AS p USING (org_id, product_id)
        WHERE o.org_id = $1
        GROUP BY o.order_no, c.email, o.order_date
        ORDER BY o.order_no`,
      [orgId],
    );
    return rows;
  });
}
const orderCount = async (orgId: string) => (await ordersOf(orgId)).length;
const importsOf = (orgId: string) =>
  withOwnerDb(async (db) => (await db.query("SELECT 1 FROM order_import_rows WHERE org_id = $1", [orgId])).rowCount ?? 0);

// ---- the throwaway companies -----------------------------------------------

async function createCompany(orgId: string): Promise<void> {
  await withOwnerDb(async (db) => {
    await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Test Staples')", [orgId]);
    await db.query(
      `INSERT INTO products (org_id, category_id, name, list_price)
       SELECT $1::text, category_id, p.name, p.price
         FROM categories, (VALUES ('Basmati Rice 5kg', 1500.00), ('Cooking Oil 1L', 600.00), ('Green Tea', 300.00)) AS p(name, price)
        WHERE org_id = $1`,
      [orgId],
    );
    await db.query(
      `INSERT INTO customers (org_id, name, email, city) VALUES
         ($1, 'Test Mart', 'buyer@testmart.example', 'Lahore'),
         ($1, 'Bano Store', 'bano@store.example', 'Karachi')`,
      [orgId],
    );
  });
  await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
    .bind(orgId, `Import Test ${orgId}`, orgId.replaceAll("_", "-"), new Date().toISOString())
    .run();
}

beforeAll(async () => {
  requireConnector();
  await createCompany(COMPANY_A);
  await createCompany(COMPANY_B);
}, 60_000);

afterAll(async () => {
  // Imports first (their rows go with them, ON DELETE CASCADE), then orders
  // (their lines go with them), then the catalogue.
  await withOwnerDb(async (db) => {
    for (const orgId of [COMPANY_A, COMPANY_B]) {
      for (const table of ["event_outbox", "order_imports", "orders", "products", "categories", "customers"]) {
        await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
      }
    }
  });
});

const A = { orgId: COMPANY_A, database: SHARED };
const B = { orgId: COMPANY_B, database: SHARED };

describe("the import consumer", { timeout: 60_000 }, () => {
  it("saves each order once, at today's list price, and acks a message delivered twice", async () => {
    const userId = await newAdmin(COMPANY_A);
    const orders = [
      order("R-1", line(2, "Basmati Rice 5kg", { quantity: "3" }), line(3, "green tea", { quantity: "1" })),
      order("R-2", line(4, "Cooking Oil 1L", { customer: "Bano Store", orderDate: "2003-01-31" })),
    ];
    const importId = await startImport(A, userId, [orders]);
    const before = await orderCount(COMPANY_A);
    const body = message({ orgId: COMPANY_A, userId }, importId, 1, orders);

    // Cloudflare may deliver the same message twice in one batch, or again later.
    const first = await deliver(IMPORT_QUEUE, [body, body]);
    expect(first.explicitAcks.sort()).toEqual(["msg-0", "msg-1"]);
    expect(first.retryMessages).toEqual([]);
    const again = await deliver(IMPORT_QUEUE, [body]);
    expect(again.explicitAcks).toEqual(["msg-0"]);

    const saved = await ordersOf(COMPANY_A);
    expect(saved.length - before).toBe(2); // one per order_ref, not four or six
    const rows = await recordedRows(COMPANY_A, importId);
    expect(rows.map((r) => [r.row_no, r.order_ref, r.status])).toEqual([
      [2, "R-1", "done"],
      [3, "R-1", "done"],
      [4, "R-2", "done"],
    ]);
    // Both lines of R-1 point at the same order; R-2 at another.
    expect(rows[0].order_no).toBe(rows[1].order_no);
    expect(rows[2].order_no).not.toBe(rows[0].order_no);
    // Old dates are kept, prices are today's list prices, capitals don't matter.
    const byNo = new Map(saved.map((o) => [o.order_no, o]));
    expect(byNo.get(rows[0].order_no!)).toMatchObject({
      customer: "buyer@testmart.example",
      day: "2024-06-15",
      lines: "Basmati Rice 5kg x3 @1500, Green Tea x1 @300",
    });
    expect(byNo.get(rows[2].order_no!)).toMatchObject({ customer: "bano@store.example", day: "2003-01-31", lines: "Cooking Oil 1L x2 @600" });
  });

  it("saves one order per order_ref when two deliveries of the same message race", async () => {
    const userId = await newAdmin(COMPANY_A);
    const orders = [order("C-1", line(2, "Green Tea")), order("C-2", line(3, "Cooking Oil 1L")), order("C-3", line(4, "Basmati Rice 5kg"))];
    const importId = await startImport(A, userId, [orders]);
    const before = await orderCount(COMPANY_A);
    const body = message({ orgId: COMPANY_A, userId }, importId, 1, orders);

    const [one, two] = await Promise.all([importMessage(body, env.AUTH_DB), importMessage(body, env.AUTH_DB)]);
    // Between them, each order was saved exactly once; the other delivery
    // found it done (before writing, or after losing the race and rolling back).
    for (let i = 0; i < orders.length; i++) {
      expect([one[i], two[i]].sort(), orders[i].orderRef).toEqual(["already_done", "saved"]);
    }
    expect((await orderCount(COMPANY_A)) - before).toBe(3);
    expect((await recordedRows(COMPANY_A, importId)).map((r) => r.status)).toEqual(["done", "done", "done"]);
  });

  it("records bad orders as failed with a reason, and still saves the good ones", async () => {
    const userId = await newAdmin(COMPANY_A);
    const orders = [
      order("OK-1", line(2, "Green Tea")),
      order("BAD-DATE", line(3, "Green Tea", { orderDate: "2025-02-30" })),
      order("BAD-CUSTOMER", line(4, "Green Tea", { customer: "nobody@nowhere.example" })),
      // One unknown product fails the whole order: never saved with a line missing.
      order("BAD-PRODUCT", line(5, "Cooking Oil 1L"), line(6, "Saffron 1kg")),
      order("OK-2", line(7, "Cooking Oil 1L", { quantity: "10000" })),
    ];
    const importId = await startImport(A, userId, [orders]);
    const before = await orderCount(COMPANY_A);

    const outcomes = await importMessage(message({ orgId: COMPANY_A, userId }, importId, 1, orders), env.AUTH_DB);
    expect(outcomes).toEqual(["saved", "failed", "failed", "failed", "saved"]);
    expect((await orderCount(COMPANY_A)) - before).toBe(2);

    const rows = await recordedRows(COMPANY_A, importId);
    expect(rows.map((r) => [r.row_no, r.status, r.problem])).toEqual([
      [2, "done", null],
      [3, "failed", "bad_date"],
      [4, "failed", "unknown_customer"],
      [5, "failed", "unknown_product"],
      [6, "failed", "unknown_product"],
      [7, "done", null],
    ]);
    const reason = (rowNo: number) => rows.find((r) => r.row_no === rowNo)!.reason;
    expect(reason(3)).toContain('row 3 has order_date "2025-02-30"');
    expect(reason(4)).toContain('Order BAD-CUSTOMER: Your company has no customer with the email or name "nobody@nowhere.example"');
    expect(reason(5)).toContain('Order BAD-PRODUCT: Your company has no product named "Saffron 1kg"');
    expect(reason(6)).toBe(reason(5)); // every row of the failed order says why
    expect(rows.filter((r) => r.status === "done").every((r) => r.order_no && !r.reason)).toBe(true);
  });

  it("stops when the user is removed after the first batch: nothing more is saved, and the import is refused", async () => {
    const userId = await newAdmin(COMPANY_A);
    const batches = [[order("RM-1", line(2, "Green Tea"))], [order("RM-2", line(3, "Green Tea")), order("RM-3", line(4, "Cooking Oil 1L"))]];
    const importId = await startImport(A, userId, batches);
    const tenant = { orgId: COMPANY_A, userId };

    expect(await importMessage(message(tenant, importId, 1, batches[0]), env.AUTH_DB)).toEqual(["saved"]);
    const before = await orderCount(COMPANY_A);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?").bind(COMPANY_A, userId).run();

    const second = await deliver(IMPORT_QUEUE, [message(tenant, importId, 2, batches[1])]);
    expect(second.explicitAcks).toEqual(["msg-0"]); // acked: retrying wouldn't help
    expect(await orderCount(COMPANY_A)).toBe(before);
    expect(await importStatus(COMPANY_A, importId)).toEqual({
      status: "refused",
      status_reason: "Stopped: the user who started it is no longer a member of the company.",
    });
    const rows = await recordedRows(COMPANY_A, importId);
    expect(rows.map((r) => [r.row_no, r.status, r.problem])).toEqual([
      [2, "done", null],
      [3, "failed", "refused"],
      [4, "failed", "refused"],
    ]);
    expect(rows[1].reason).toBe("Not imported: the user who started it is no longer a member of the company.");

    // Re-added later, the import stays refused: a redelivery saves nothing.
    await addMember(COMPANY_A, userId, "admin");
    expect(await importMessage(message(tenant, importId, 2, batches[1]), env.AUTH_DB)).toEqual(["already_done", "already_done"]);
    expect(await orderCount(COMPANY_A)).toBe(before);
    expect((await importStatus(COMPANY_A, importId)).status).toBe("refused");
  });

  it("stops when the user is demoted to member mid-import, before the next order", async () => {
    const userId = await newAdmin(COMPANY_A);
    const orders = [order("DM-1", line(2, "Green Tea")), order("DM-2", line(3, "Cooking Oil 1L"))];
    const importId = await startImport(A, userId, [[orders[0]], [orders[1]]]);
    const tenant = { orgId: COMPANY_A, userId };

    expect(await importMessage(message(tenant, importId, 1, [orders[0]]), env.AUTH_DB)).toEqual(["saved"]);
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(COMPANY_A, userId).run();
    const before = await orderCount(COMPANY_A);
    expect(await importMessage(message(tenant, importId, 2, [orders[1]]), env.AUTH_DB)).toEqual(["refused"]);

    expect(await orderCount(COMPANY_A)).toBe(before);
    expect(await importStatus(COMPANY_A, importId)).toEqual({
      status: "refused",
      status_reason: "Stopped: the user who started it is no longer a company admin.",
    });
    expect((await recordedRows(COMPANY_A, importId)).map((r) => [r.row_no, r.status, r.problem])).toEqual([
      [2, "done", null],
      [3, "failed", "refused"],
    ]);
  });

  it("writes nothing in either company when the envelope names company B but the import is A's", async () => {
    // An admin of BOTH companies, so the role check passes in B: only the
    // import's ownership can stop it.
    const userId = await newAdmin(COMPANY_A, COMPANY_B);
    const orders = [order("X-1", line(2, "Green Tea"))];
    const importId = await startImport(A, userId, [orders]);
    const [beforeA, beforeB, rowsB] = [await orderCount(COMPANY_A), await orderCount(COMPANY_B), await importsOf(COMPANY_B)];

    const result = await deliver(IMPORT_QUEUE, [message({ orgId: COMPANY_B, userId }, importId, 1, orders)]);
    expect(result.explicitAcks).toEqual(["msg-0"]); // a forged message is dropped, not retried

    expect(await orderCount(COMPANY_A)).toBe(beforeA);
    expect(await orderCount(COMPANY_B)).toBe(beforeB);
    expect(await recordedRows(COMPANY_A, importId)).toEqual([]);
    expect(await importsOf(COMPANY_B)).toBe(rowsB);
    expect((await importStatus(COMPANY_A, importId)).status).toBe("queued");
  });

  it("writes nothing when the envelope names another user of the same company", async () => {
    const owner = await newAdmin(COMPANY_A);
    const colleague = await newAdmin(COMPANY_A); // also an admin: the role check alone would pass
    const orders = [order("U-1", line(2, "Green Tea"))];
    const importId = await startImport(A, owner, [orders]);
    const before = await orderCount(COMPANY_A);

    expect(await importMessage(message({ orgId: COMPANY_A, userId: colleague }, importId, 1, orders), env.AUTH_DB)).toEqual([]);
    expect(await orderCount(COMPANY_A)).toBe(before);
    expect(await recordedRows(COMPANY_A, importId)).toEqual([]);

    // The control: the right user's message is saved.
    expect(await importMessage(message({ orgId: COMPANY_A, userId: owner }, importId, 1, orders), env.AUTH_DB)).toEqual(["saved"]);
  });

  it("records a dead-lettered message's rows as failed, leaves done rows alone, and the import finishes", async () => {
    const userId = await newAdmin(COMPANY_A);
    const batches = [[order("DL-1", line(2, "Green Tea"))], [order("DL-2", line(3, "Green Tea"), line(4, "Cooking Oil 1L"))]];
    const importId = await startImport(A, userId, batches);
    const tenant = { orgId: COMPANY_A, userId };
    const bodies = batches.map((orders, i) => message(tenant, importId, i + 1, orders));
    await importMessage(bodies[0], env.AUTH_DB);
    const before = await orderCount(COMPANY_A);

    // Batch 1 is redelivered to the DLQ too (at-least-once): its saved row must stay done.
    const result = await deliver(DEAD_LETTER_QUEUE, bodies, 4);
    expect(result.explicitAcks.sort()).toEqual(["msg-0", "msg-1"]);

    expect(await orderCount(COMPANY_A)).toBe(before); // the DLQ never saves an order
    const rows = await recordedRows(COMPANY_A, importId);
    expect(rows.map((r) => [r.row_no, r.status, r.problem])).toEqual([
      [2, "done", null],
      [3, "failed", "dead_letter"],
      [4, "failed", "dead_letter"],
    ]);
    expect(rows[0].order_no).not.toBeNull();
    expect(rows[1].reason).toContain("couldn't process this row after 4 tries");
    // Every one of the import's 3 rows is recorded, so get_import_status reports it finished.
    expect(rows).toHaveLength(3);
    expect((await importStatus(COMPANY_A, importId)).status).toBe("queued");
  });

  it("records nothing from the dead-letter queue for an envelope naming another company", async () => {
    const userId = await newAdmin(COMPANY_A, COMPANY_B);
    const orders = [order("DLX-1", line(2, "Green Tea"))];
    const importId = await startImport(A, userId, [orders]);
    const result = await deliver(DEAD_LETTER_QUEUE, [message({ orgId: COMPANY_B, userId }, importId, 1, orders)], 4);
    expect(result.explicitAcks).toEqual(["msg-0"]);
    expect(await recordedRows(COMPANY_A, importId)).toEqual([]);
  });

  it("saves an enterprise company's import in its own database, never the shared one", async () => {
    requireConnector("HYPERDRIVE_RETAILER");
    // Loaded once with: npm run db:seed -- retailer_test HYPERDRIVE_RETAILER
    const customer = await forTenant(RETAILER, async (db) => (await db.query<{ email: string }>("SELECT email FROM customers ORDER BY customer_id LIMIT 1")).rows[0].email);
    await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, 'Retailer', 'retailer-test', ?)")
      .bind(RETAILER.orgId, new Date().toISOString())
      .run();
    await env.AUTH_DB.prepare("INSERT OR IGNORE INTO tenants (org_id, tier, database_binding) VALUES (?, 'enterprise', ?)")
      .bind(RETAILER.orgId, RETAILER.database)
      .run();
    const userId = await newAdmin(RETAILER.orgId);
    // A customer that exists only in the retailer's database, and a product
    // nobody sells. The connector can't delete orders, so this test saves
    // none; the reason it fails proves where the customer was looked up:
    // in the shared database it would say "no customer", here it says "no product".
    const orders = [order("ENT-1", line(2, "No Such Product (import test)", { customer }))];
    const importId = await startImport(RETAILER, userId, [orders]);

    expect(await importMessage(message({ orgId: RETAILER.orgId, userId }, importId, 1, orders), env.AUTH_DB)).toEqual(["failed"]);
    const rows = await forTenant(RETAILER, async (db) =>
      (await db.query<RowRecord>("SELECT row_no, status, problem, reason FROM order_import_rows WHERE org_id = $1 AND import_id = $2", [RETAILER.orgId, importId])).rows,
    );
    expect(rows).toEqual([
      { row_no: 2, status: "failed", problem: "unknown_product", reason: expect.stringContaining('Your company has no product named "No Such Product (import test)"') },
    ]);
    // Nothing about it in the shared database.
    const shared = await withOwnerDb(async (db) =>
      (await db.query("SELECT 1 FROM order_imports WHERE import_id = $1 UNION ALL SELECT 1 FROM order_import_rows WHERE import_id = $1", [importId])).rowCount,
    );
    expect(shared).toBe(0);
  });

  it("acks a malformed message without writing anything", async () => {
    const userId = await newAdmin(COMPANY_A);
    const orders = [order("M-1", line(2, "Green Tea"))];
    const importId = await startImport(A, userId, [orders]);
    const good = message({ orgId: COMPANY_A, userId }, importId, 1, orders);
    const before = await orderCount(COMPANY_A);

    const result = await deliver(IMPORT_QUEUE, [
      "not json at all",
      { ...good, v: 2 }, // a format this consumer doesn't know
      { ...good, extra: "field" }, // strict: unknown fields are refused
      { ...good, tenant: { ...good.tenant, orgId: "bad id!" } },
      { ...good, orders: [order("M-1", ...Array.from({ length: 51 }, (_, i) => line(2 + i, "Green Tea")))] }, // over 50 rows
    ]);
    expect(result.explicitAcks.sort()).toEqual(["msg-0", "msg-1", "msg-2", "msg-3", "msg-4"]);
    expect(result.retryMessages).toEqual([]);
    expect(await orderCount(COMPANY_A)).toBe(before);
    expect(await recordedRows(COMPANY_A, importId)).toEqual([]);
  });

  it("retries a message, waiting longer each time, when the company's database can't be reached", async () => {
    // A company whose tenants row names a binding that doesn't exist: the
    // router refuses it, as it would refuse an unreachable database.
    const broken = `test_import_broken_${suffix()}`;
    await env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, 'Broken', ?, ?)")
      .bind(broken, broken.replaceAll("_", "-"), new Date().toISOString())
      .run();
    await env.AUTH_DB.prepare("INSERT INTO tenants (org_id, tier, database_binding) VALUES (?, 'enterprise', 'HYPERDRIVE_MISSING')").bind(broken).run();
    const userId = await newAdmin(broken);
    const body = message({ orgId: broken, userId }, crypto.randomUUID(), 1, [order("B-1", line(2, "Green Tea"))]);

    // getQueueResult reports which messages were retried, but not the delay
    // asked for, so the delay is read from the consumer's own log line.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect((await deliver(IMPORT_QUEUE, [body], 1)).retryMessages).toEqual([expect.objectContaining({ msgId: "msg-0" })]);
      expect((await deliver(IMPORT_QUEUE, [body], 3)).retryMessages).toEqual([expect.objectContaining({ msgId: "msg-0" })]);
      const delays = warn.mock.calls.map(([line]) => line as { event?: string }).filter((line) => line.event === "import.retry");
      expect(delays).toEqual([
        expect.objectContaining({ attempt: 1, delaySeconds: 30 }),
        expect.objectContaining({ attempt: 3, delaySeconds: 120 }),
      ]);
    } finally {
      warn.mockRestore();
    }
  });
});
