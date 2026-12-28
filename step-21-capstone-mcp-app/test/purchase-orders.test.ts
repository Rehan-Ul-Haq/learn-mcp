// Purchase orders: who has to approve, and that nothing is counted twice.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { approveOrder, cancelOrder, createOrder, listOrders, markSent, readOrder, receiveOrder } from "../src/inventory/orders";
import { findProduct, saveProduct } from "../src/inventory/products";
import { stockOf } from "../src/inventory/stock";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { deleteCompanies, newActor, reason, run, seed } from "./helpers/inventory";

const shop = newActor(); // limit 50,000
const boss = { ...shop, userId: "user_boss" };
type Items = { product: string; quantity: number }[];

const raise = (supplier: string, items: Items, who = shop) => run(who, (db) => createOrder(db, who, { supplier, items }));
const read = (order_no: string) => run(shop, (db) => readOrder(db, shop.orgId, order_no));
const stock = async (code: string) => {
  const { id } = await run(shop, (db) => findProduct(db, shop.orgId, code));
  return (await forTenant(shop, (db) => stockOf(db, shop.orgId, id))).on_hand;
};
// An order from raising to sent.
async function sent(supplier: string, items: Items): Promise<string> {
  const { order_no } = await raise(supplier, items);
  await run(shop, (db) => approveOrder(db, boss, order_no));
  await run(shop, (db) => markSent(db, shop, order_no));
  return order_no;
}

const others: string[] = [];
beforeAll(async () => {
  requireConnector();
  await seed(shop.orgId, "hardware");
}, 60_000);
afterAll(() => deleteCompanies([shop.orgId, ...others]));

describe("raising an order", () => {
  it("is approved at once up to the limit, and splitting a larger one doesn't avoid the manager", async () => {
    // Paint 2,850 x 12 = 34,200: within 50,000. The same again makes 68,400.
    const first = await raise("Punjab Tools and Paint", [{ product: "PNT-WHT", quantity: 12 }]);
    expect(await read(first.order_no)).toMatchObject({ status: "approved", approval: "within_limit", approved_by: null, total: 34_200 });
    const second = await raise("punjab tools and paint", [{ product: "PNT-WHT", quantity: 12 }]);
    expect(await read(second.order_no)).toMatchObject({ status: "awaiting_approval", approval: null });
    // Another supplier has a day of its own.
    const other = await raise("Karachi Fasteners Co", [{ product: "SCR-650", quantity: 10 }]);
    expect(await read(other.order_no)).toMatchObject({ status: "approved" });
  });

  it("still adds up two orders raised at the same moment", async () => {
    const both = await Promise.all([1, 2].map(() => raise("Saddar Wholesale", [{ product: "CBL-015", quantity: 4 }]))); // 31,200 each
    expect((await Promise.all(both.map((o) => read(o.order_no)))).map((o) => o.status).sort()).toEqual(["approved", "awaiting_approval"]);
  });

  it("allows exactly the limit, and makes everything wait when the limit is 0", async () => {
    const who = newActor();
    others.push(who.orgId);
    await seed(who.orgId, "hardware");
    const limit = (amount: number) => withOwnerDb((db) => db.query("UPDATE company_settings SET approval_limit = $2 WHERE org_id = $1", [who.orgId, amount]));
    const status = async (quantity: number) => {
      const { order_no } = await raise("Karachi Fasteners Co", [{ product: "SCR-440", quantity }], who); // 320 each
      return (await run(who, (db) => readOrder(db, who.orgId, order_no))).status;
    };
    await limit(0);
    expect(await status(10)).toBe("awaiting_approval");
    await limit(6400);
    expect(await status(20)).toBe("approved");
  });

  it("uses the supplier's price and minimum, and refuses what they don't sell", async () => {
    expect(await reason(shop, (db) => createOrder(db, shop, { supplier: "Lahore Steel Traders", items: [{ product: "HNG-075", quantity: 5 }] }))).toContain("at least 20 of HNG-075");
    expect(await reason(shop, (db) => createOrder(db, shop, { supplier: "Lahore Steel Traders", items: [{ product: "PNT-WHT", quantity: 5 }] }))).toContain("no price for PNT-WHT");
    expect(await reason(shop, (db) => createOrder(db, shop, { supplier: "Nobody", items: [{ product: "PNT-WHT", quantity: 5 }] }))).toContain('no supplier called "Nobody"');
  });

  it("keeps the price it was raised at when the supplier's price changes", async () => {
    const { order_no } = await raise("Lahore Steel Traders", [{ product: "HNG-100", quantity: 20 }]);
    await run(shop, (db) => saveProduct(db, shop.orgId, { code: "HNG-100", prices: [{ supplier: "Lahore Steel Traders", unit_cost: 999 }] }, "change"));
    expect(await read(order_no)).toMatchObject({ total: 2400, lines: [{ unit_cost: 120, supplier_code: "LST-H100" }] });
  });
});

// Up to 15 transactions one after another, each with its own connection to Neon.
describe("an order's life", { timeout: 90_000 }, () => {
  it("waits, is approved, sent, partly received, then received", async () => {
    const before = await stock("LCK-MRT");
    const { order_no } = await raise("Lahore Steel Traders", [{ product: "LCK-MRT", quantity: 25 }]); // 61,250
    expect(await reason(shop, (db) => markSent(db, shop, order_no))).toContain("waiting for a manager");
    expect(await reason(shop, (db) => receiveOrder(db, shop, order_no, { delivery_ref: "A-1" }))).toContain("isn't marked as sent");

    expect(await run(shop, (db) => approveOrder(db, boss, order_no))).toEqual({ changed: true });
    expect(await run(shop, (db) => approveOrder(db, { ...shop, userId: "user_other" }, order_no))).toEqual({ changed: false });
    expect(await read(order_no)).toMatchObject({ status: "approved", approval: "manager", approved_by: "user_boss", raised_by: shop.userId });

    await run(shop, (db) => markSent(db, shop, order_no));
    expect(await run(shop, (db) => markSent(db, shop, order_no))).toEqual({ changed: false });

    await run(shop, (db) => receiveOrder(db, shop, order_no, { delivery_ref: "A-1", items: [{ product: "LCK-MRT", quantity: 10 }] }));
    expect(await read(order_no)).toMatchObject({ status: "sent", lines: [{ quantity: 25, received: 10 }] });
    await run(shop, (db) => receiveOrder(db, shop, order_no, { delivery_ref: "A-2" })); // the rest
    expect(await read(order_no)).toMatchObject({ status: "received", lines: [{ received: 25 }] });
    expect(await stock("LCK-MRT")).toBe(before + 25);
    expect(await reason(shop, (db) => cancelOrder(db, boss, order_no, "Too late"))).toContain("already arrived");
  });

  it("counts a delivery once, whether it is repeated or sent twice at the same moment", async () => {
    const before = await stock("BRS-050");
    const order_no = await sent("Punjab Tools and Paint", [{ product: "BRS-050", quantity: 24 }]);
    const deliver = (quantity: number) => (db: Parameters<typeof receiveOrder>[0]) => receiveOrder(db, shop, order_no, { delivery_ref: "DN-9", items: [{ product: "BRS-050", quantity }] });
    const both = await Promise.all([run(shop, deliver(12)), run(shop, deliver(12))]);
    expect(both.map((r) => r.changed).sort()).toEqual([false, true]);
    expect(await run(shop, deliver(12))).toEqual({ changed: false });
    expect(await reason(shop, deliver(7))).toContain("already booked in");
    expect(await stock("BRS-050")).toBe(before + 12);
  });

  it("refuses more than was ordered, and products that weren't", async () => {
    const order_no = await sent("Punjab Tools and Paint", [{ product: "HMR-CLW", quantity: 5 }]);
    const deliver = (items: Items) => reason(shop, (db) => receiveOrder(db, shop, order_no, { delivery_ref: "DN-1", items }));
    expect(await deliver([{ product: "HMR-CLW", quantity: 6 }])).toContain("HMR-CLW has 5 still to come, not 6");
    expect(await deliver([{ product: "HMR-CLW", quantity: 1 }, { product: "HNG-075", quantity: 1 }])).toContain("HNG-075 isn't on");
    expect(await read(order_no)).toMatchObject({ lines: [{ received: 0 }] });
  });

  it("can't be sent, received or approved once cancelled", async () => {
    const { order_no } = await raise("Lahore Steel Traders", [{ product: "HDL-SS", quantity: 40 }]);
    await run(shop, (db) => cancelOrder(db, boss, order_no, "Not needed"));
    expect(await run(shop, (db) => cancelOrder(db, shop, order_no, "Again"))).toEqual({ changed: false });
    expect(await read(order_no)).toMatchObject({ status: "cancelled", cancelled_by: "user_boss", cancel_reason: "Not needed" });
    expect(await reason(shop, (db) => approveOrder(db, boss, order_no))).toContain("was cancelled");
    expect(await reason(shop, (db) => markSent(db, shop, order_no))).toContain("was cancelled");
    expect(await reason(shop, (db) => receiveOrder(db, shop, order_no, { delivery_ref: "X-1" }))).toContain("was cancelled");
  });
});

describe("finding orders", () => {
  it("lists what is late, what waits, and pages newest first without repeats", async () => {
    const list = (status: "late" | "awaiting_approval" | "all", limit = 50, after?: { day: string; no: string }) => forTenant(shop, (db) => listOrders(db, shop.orgId, { status, limit, after }));
    expect((await list("late")).rows).toMatchObject([{ supplier: "Lahore Steel Traders", late: true, units_ordered: 132, units_received: 52, total: 73_700 }]);
    const waiting = (await list("awaiting_approval")).rows.find((o) => o.order_no.endsWith("DEM03"));
    expect(waiting).toMatchObject({ days_waiting: 5, total: 159_900 });

    const all = (await list("all")).rows.map((o) => o.order_no);
    const paged: string[] = [];
    for (let after: { day: string; no: string } | undefined, more = true; more; ) {
      const page = await list("all", 4, after);
      paged.push(...page.rows.map((o) => o.order_no));
      const last = page.rows.at(-1)!;
      after = { day: last.raised_on, no: last.order_no };
      more = page.more;
    }
    expect(paged).toEqual(all);
    expect(new Set(paged).size).toBe(paged.length);
  });
});
