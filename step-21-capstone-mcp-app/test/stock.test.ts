// Stock on hand, what is low, what to order, and the rules for changing it.
//
// The expected numbers were worked out by hand from scripts/seed-data.ts, not
// with the server's own query.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { applyCounts, listStock, recordMovement, stockCounts, stockOf } from "../src/inventory/stock";
import { findProduct, recentMovements, saveProduct, saveSupplier } from "../src/inventory/products";
import { requireConnector } from "./helpers/db";
import { deleteCompanies, newActor, reason, run, seed } from "./helpers/inventory";

const shop = newActor(); // only read
const busy = newActor(); // changed by these tests
const sell = (product: string, quantity: number) => (db: Parameters<typeof recordMovement>[0]) => recordMovement(db, busy, { kind: "sold", items: [{ product, quantity }] });
const idOf = async (product: string) => (await run(busy, (db) => findProduct(db, busy.orgId, product))).id;
const left = async (product: string) => {
  const id = await idOf(product);
  return (await forTenant(busy, (db) => stockOf(db, busy.orgId, id))).on_hand;
};

beforeAll(async () => {
  requireConnector();
  await Promise.all([seed(shop.orgId, "hardware"), seed(busy.orgId, "hardware")]);
}, 60_000);
afterAll(() => deleteCompanies([shop.orgId, busy.orgId]));

describe("what is in stock", () => {
  it("adds up the movements, counts what is on its way, and says what to order", async () => {
    const { rows } = await forTenant(shop, (db) => listStock(db, shop.orgId, { show: "all", limit: 50 }));
    const of = (code: string) => rows.find((row) => row.code === code);
    expect(rows).toHaveLength(18);
    // 120 counted - 108 sold + 40 delivered = 52; 60 of the 100 ordered are still to come.
    expect(of("HNG-075")).toMatchObject({ on_hand: 52, on_order: 60, state: "ok", suggested_quantity: 0, supplier: "Lahore Steel Traders", unit_cost: 85 });
    // 60 + 30 delivered - 65 sold - 1 used = 24, at most 25: low. 80 - 24 = 56.
    expect(of("SCR-440")).toMatchObject({ on_hand: 24, on_order: 0, state: "low", suggested_quantity: 56 });
    // Out, but 100 are coming, so nothing more to order.
    expect(of("NAL-050")).toMatchObject({ on_hand: 0, on_order: 100, state: "out", suggested_quantity: 0 });
    // An order that still waits for approval counts as on its way; a cancelled one doesn't.
    expect(of("CBL-015")).toMatchObject({ on_hand: 5, on_order: 20, state: "low", suggested_quantity: 0 });
    expect(of("GLV-WRK")).toMatchObject({ on_hand: 19, on_order: 0 });
  });

  it("filters low and out, and counts the whole company", async () => {
    const codes = async (show: "low" | "out") => (await forTenant(shop, (db) => listStock(db, shop.orgId, { show, limit: 50 }))).rows.map((r) => r.code);
    expect(await codes("low")).toEqual(["CBL-015", "LCK-MRT", "NAL-050", "PNT-WHT", "SCR-440", "TPM-005"]);
    expect(await codes("out")).toEqual(["NAL-050"]);
    expect(await forTenant(shop, (db) => stockCounts(db, shop.orgId))).toEqual({ products: 18, low: 5, out: 1 });
  });

  it("pages through everything once, in order", async () => {
    const seen: string[] = [];
    for (let after: string | undefined, more = true; more; after = seen.at(-1)) {
      const page = await forTenant(shop, (db) => listStock(db, shop.orgId, { show: "all", limit: 5, after }));
      seen.push(...page.rows.map((r) => r.code));
      more = page.more;
    }
    expect(seen).toHaveLength(18);
    expect(seen).toEqual([...new Set(seen)].sort());
  });

  it("searches codes, names and categories, and treats % as a character", async () => {
    const find = async (search: string) => (await forTenant(shop, (db) => listStock(db, shop.orgId, { show: "all", search, limit: 50 }))).rows.map((r) => r.code);
    expect(await find("hinge")).toEqual(["HNG-075", "HNG-100"]);
    expect(await find("paint")).toEqual(["BRS-050", "PNT-WHT"]);
    expect(await find("%")).toEqual([]);
  });
});

describe("goods in and out", () => {
  it("takes out what was sold, by code or name, and records who did it", async () => {
    const saved = await run(busy, (db) => recordMovement(db, busy, { kind: "sold", items: [{ product: "hng-100", quantity: 8 }, { product: "Hand saw 18 inch", quantity: 1 }] }));
    expect(saved).toMatchObject([{ code: "HNG-100", change: -8, on_hand: 50 }, { code: "SAW-HND", change: -1, on_hand: 8 }]);
    const id = await idOf("HNG-100");
    expect((await forTenant(busy, (db) => recentMovements(db, busy.orgId, id)))[0]).toMatchObject({ kind: "sold", change: -8, by: busy.userId });
  });

  it("saves none of the products when one hasn't enough", async () => {
    const before = await left("BRS-050");
    const why = await reason(busy, (db) => recordMovement(db, busy, { kind: "used", items: [{ product: "BRS-050", quantity: 1 }, { product: "HMR-CLW", quantity: 10 }] }));
    expect(why).toContain("HMR-CLW: 9 on hand, 10 asked for");
    expect(await left("BRS-050")).toBe(before);
  });

  it("lets only one of two people take the last item", async () => {
    await run(busy, sell("LCK-MRT", 6)); // 7 - 6 = 1 left
    // The second sale starts while the first is written but not yet saved. It has
    // to wait for the first. If it didn't, it would finish now, still seeing one
    // left, so the first gives it time to try.
    let second: Promise<{ ok: boolean }> | undefined;
    const first = await forTenant(
      busy,
      async (db) => {
        const sold = await sell("LCK-MRT", 1)(db);
        second = forTenant(busy, sell("LCK-MRT", 1), { write: true });
        await Promise.race([second, new Promise((resolve) => setTimeout(resolve, 2500))]);
        return sold;
      },
      { write: true },
    );
    expect([first.ok, (await second)?.ok]).toEqual([true, false]);
    expect(await left("LCK-MRT")).toBe(0);
  });

  it("refuses a product it doesn't know, or one listed twice", async () => {
    expect(await reason(busy, sell("NOPE-1", 1))).toContain('no product with the code or name "NOPE-1"');
    const twice = { kind: "sold" as const, items: [{ product: "HNG-075", quantity: 1 }, { product: "Door hinge 75 mm", quantity: 1 }] };
    expect(await reason(busy, (db) => recordMovement(db, busy, twice))).toContain("listed twice");
  });

  it("sets stock to what was counted, and the same count again adds nothing", async () => {
    const id = await idOf("GLV-WRK");
    const count = () => forTenant(busy, (db) => applyCounts(db, busy, [{ id, counted: 17 }], "Two pairs were damaged"), { write: true });
    expect([...(await count()).values()]).toEqual([-2]);
    expect([...(await count()).values()]).toEqual([0]);
    const history = await forTenant(busy, (db) => recentMovements(db, busy.orgId, id));
    expect(history.filter((m) => m.kind === "counted" && m.change === -2)).toMatchObject([{ reason: "Two pairs were damaged", by: busy.userId }]);
  });
});

describe("saving a product or a supplier", () => {
  // The tool asks nobody before adding, so an "add" must never change what exists.
  it("doesn't change one that somebody else added a moment ago", async () => {
    expect(await reason(busy, (db) => saveProduct(db, busy.orgId, { code: "HNG-075", name: "Other", unit: "piece" }, "add"))).toContain("Somebody else just added HNG-075");
    expect(await reason(busy, (db) => saveSupplier(db, busy.orgId, { name: "saddar wholesale", phone: "1" }, "add"))).toContain("Somebody else just added");
    expect((await run(busy, (db) => findProduct(db, busy.orgId, "HNG-075"))).name).toBe("Door hinge 75 mm");
  });

  it("refuses a preferred supplier with no price, and a target below the reorder point, saving nothing", async () => {
    const save = (changes: object) => reason(busy, (db) => saveProduct(db, busy.orgId, { code: "HNG-075", name: "Renamed", ...changes }, "change"));
    expect(await save({ preferred_supplier: "Punjab Tools and Paint" })).toContain("has no price for HNG-075");
    expect(await save({ reorder_point: 50, target_level: 40 })).toContain("can't be below the reorder point");
    expect((await run(busy, (db) => findProduct(db, busy.orgId, "HNG-075"))).name).toBe("Door hinge 75 mm");
  });
});
