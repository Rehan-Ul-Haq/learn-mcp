// The dashboard's figures and what the reorder form starts with.
//
// The expected figures are worked out here from the sample data, line by line,
// without the server's SQL. If both were wrong in the same way, this would miss
// it, so a few are also written out as numbers.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Sample, SAMPLES } from "../scripts/seed-data";
import { forTenant } from "../src/db/tenant";
import { dashboardPart } from "../src/inventory/dashboard";
import { createOrder } from "../src/inventory/orders";
import { oneMatch, reorderForm, type Wanted } from "../src/inventory/reorder";
import { dayIn } from "../src/inventory/shared";
import { fitToBudget, formText } from "../src/tools/open-reorder-form";
import { RESULT_BUDGET, resultSize } from "../src/widgets/budget";
import type { DashboardPart, DashboardView, ReorderFormOutput } from "../src/widgets/contracts";
import { requireConnector } from "./helpers/db";
import { deleteCompanies, newActor, run, seed } from "./helpers/inventory";

const shop = newActor(); // only read
const buyer = newActor(); // raises an order
const empty = newActor(); // no data at all
const sample: Sample = SAMPLES.hardware;

const onHand = (code: string) =>
  sample.products.find((p) => p.code === code)!.opening +
  sample.movements.filter(([c]) => c === code).reduce((sum, [, kind, quantity]) => sum + (kind === "returned" ? quantity : -quantity), 0) +
  sample.orders.flatMap((o) => o.deliveries ?? []).flatMap((d) => d.items).filter(([c]) => c === code).reduce((sum, [, quantity]) => sum + quantity, 0);

const show = <T extends DashboardView["type"]>(who: typeof shop, part: DashboardPart, days = 30) =>
  forTenant(who, (db) => dashboardPart(db, who.orgId, part, { days, today: dayIn("Asia/Karachi"), currency: "PKR" })) as Promise<Extract<DashboardView, { type: T }>>;
const open = (wanted: Wanted = {}, who = shop) => forTenant(who, (db) => reorderForm(db, who.orgId, wanted));

beforeAll(async () => {
  requireConnector();
  await Promise.all([seed(shop.orgId, "hardware"), seed(buyer.orgId, "hardware")]);
}, 60_000);
afterAll(() => deleteCompanies([shop.orgId, buyer.orgId]));

describe("the dashboard", { timeout: 60_000 }, () => {
  it("overview: value, low, out, waiting and late", async () => {
    const value = sample.products.reduce((sum, p) => sum + onHand(p.code) * p.prices[0][1], 0);
    const { figures } = await show<"kpi">(shop, "overview");
    expect(figures.map(({ label, value: v }) => [label, v])).toEqual([
      ["Stock value (estimate)", value],
      ["Running low", 5],
      ["Out of stock", 1],
      ["Waiting for approval", 1],
      ["Late deliveries", 1],
    ]);
    expect(figures[3].detail).toBe("worth PKR 159,900.00"); // 20 coils at 7,800 and 60 rolls at 65
  });

  it("running_low: what has run out first, then the lowest against its reorder point", async () => {
    const { rows } = await show<"table">(shop, "running_low");
    // 0/30, 6/12 = 0.5, 5/8 = 0.63, 7/10 = 0.7, 9/10 = 0.9, 24/25 = 0.96
    expect(rows.map((r) => [r.code, r.on_hand, r.suggested_quantity])).toEqual([
      ["NAL-050", 0, null], ["PNT-WHT", 6, null], ["CBL-015", 5, null], ["LCK-MRT", 7, null], ["TPM-005", 9, 27], ["SCR-440", 24, 56],
    ]);
  });

  it("stock_value: by category, largest first, and it adds up", async () => {
    const byCategory = new Map<string, number>();
    for (const p of sample.products) byCategory.set(p.category, (byCategory.get(p.category) ?? 0) + onHand(p.code) * p.prices[0][1]);
    const { points } = await show<"chart">(shop, "stock_value");
    expect(points.map((p) => [p.label, p.value])).toEqual([...byCategory].sort((a, b) => b[1] - a[1]));
    expect(points.reduce((sum, p) => sum + p.share!, 0)).toBeCloseTo(100, 0);
  });

  it("waiting_approval and late_deliveries: the orders, and for how many days", async () => {
    expect((await show<"table">(shop, "waiting_approval")).rows).toMatchObject([{ supplier: "Saddar Wholesale", since: 5, total: 159_900 }]);
    expect((await show<"table">(shop, "late_deliveries")).rows).toMatchObject([{ supplier: "Lahore Steel Traders", since: 7, arrived: "52 of 132" }]);
  });

  it.each([7, 30, 60])("most_used: sold and used in the last %i days, and not what came back", async (days) => {
    const used = new Map<string, number>();
    for (const [code, kind, quantity, ago] of sample.movements) if (kind !== "returned" && ago < days) used.set(code, (used.get(code) ?? 0) + quantity);
    const expected = [...used].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 10);
    const { points } = await show<"chart">(shop, "most_used", days);
    expect(points.map((p) => p.value)).toEqual(expected.map(([, quantity]) => quantity));
    expect(points[0].label).toContain(sample.products.find((p) => p.code === expected[0][0])!.name);
  });

  it("says so in words for a company with nothing yet", async () => {
    for (const part of ["overview", "running_low", "stock_value", "waiting_approval", "late_deliveries", "most_used"] as const) {
      const view = await show(empty, part);
      expect(view.type === "kpi" ? view.figures : view.type === "chart" ? view.points : view.rows, part).toEqual([]);
      expect(view.empty, part).toBeTruthy();
    }
  });
});

describe("the reorder form", { timeout: 60_000 }, () => {
  it("opens the supplier with something to reorder, filled in", async () => {
    // One product each from two suppliers: the first by name.
    const form = await open();
    expect(form).toMatchObject({ supplier: "Karachi Fasteners Co", lines: [{ code: "SCR-440", quantity: 56 }], unmatched: [], currency: "PKR" });
    expect(form.suppliers.map((s) => [s.name, s.to_reorder, s.estimated_cost])).toEqual([
      ["Karachi Fasteners Co", 1, 17_920], ["Punjab Tools and Paint", 1, 11_340], ["Lahore Steel Traders", 0, 0], ["Saddar Wholesale", 0, 0],
    ]);
    expect(form.approved_at_once_up_to).toBe(50_000);
  });

  it("starts from what the user said: part of a name, and a quantity or the least that is sold", async () => {
    const form = await open({ supplier: "lahore", items: [{ product: "mortise", quantity: 8 }, { product: "HNG-100" }] });
    expect(form).toMatchObject({ supplier: "Lahore Steel Traders", lines: [{ code: "LCK-MRT", quantity: 8 }, { code: "HNG-100", quantity: 20 }] });
  });

  it("says what else needs ordering when it opens for one product only", async () => {
    const one = await open({ supplier: "Karachi Fasteners Co", items: [{ product: "NAL-050" }] });
    expect(one.lines.map((l) => l.code)).toEqual(["NAL-050"]);
    expect(formText(one)).toMatch(/also to reorder from .*: 56 of SCR-440 .*Tell the user/);
    expect(formText(await open({ supplier: "Karachi Fasteners Co" }))).not.toContain("Not in this order"); // it has everything
  });

  it("finds who sells the products when no supplier was named", async () => {
    expect((await open({ items: [{ product: "paint brush" }, { product: "claw hammer" }] })).supplier).toBe("Punjab Tools and Paint");
    // Two suppliers sell hinge 75; Lahore Steel is the preferred one.
    expect((await open({ items: [{ product: "HNG-075" }] })).supplier).toBe("Lahore Steel Traders");
  });

  it("asks instead of guessing: an unknown supplier, a word that fits two products", async () => {
    expect(await open({ supplier: "Nobody", items: [{ product: "hinge" }] })).toMatchObject({ supplier: null, lines: [], unmatched: ["Nobody", "hinge"] });
    expect(await open({ supplier: "Lahore Steel Traders", items: [{ product: "hinge" }] })).toMatchObject({ lines: [], unmatched: ["hinge"] });
    expect(oneMatch(["Tape", "Tape measure"], "tape", (s) => [s])).toBe("Tape"); // exactly the same words win
  });

  it("doesn't suggest what is normally bought from somebody else", async () => {
    const saddar = await open({ supplier: "Saddar Wholesale" }); // sells SCR-440 too, but isn't preferred for it
    expect(saddar.products.find((p) => p.code === "SCR-440")).toMatchObject({ unit_cost: 350, state: "low", suggested_quantity: 0 });
    expect(saddar.lines).toEqual([]);
  });

  it("gives the same answer about approval as saving does, after earlier orders that day", async () => {
    const order = (quantity: number) => run(buyer, (db) => createOrder(db, buyer, { supplier: "Punjab Tools and Paint", items: [{ product: "HMR-CLW", quantity }] })); // 950 each
    await order(40); // 38,000 of the 50,000
    expect((await open({ supplier: "Punjab Tools and Paint" }, buyer)).approved_at_once_up_to).toBe(12_000);
    expect((await open({ supplier: "Karachi Fasteners Co" }, buyer)).approved_at_once_up_to).toBe(50_000);
  });

  it("is empty, and says what to do, for a company with no suppliers", async () => {
    const form = await open({}, empty);
    expect(form).toMatchObject({ suppliers: [], supplier: null, products: [], lines: [] });
    expect(formText(form)).toContain("no supplier has a price list");
  });

  it("is cut to fit what a chat app accepts, from the end, and says so", () => {
    const products = Array.from({ length: 200 }, (_, i) => ({
      code: `P-${i}`.padEnd(40, "0"), name: `${i} `.padEnd(200, "x"), unit: "x".repeat(20), on_hand: 0, on_order: 0, reorder_point: 1_000_000,
      state: "out" as const, unit_cost: 9_999_999_999.99, min_order: 100_000, suggested_quantity: 100_000,
    }));
    const suppliers = Array.from({ length: 100 }, (_, i) => ({ name: `${i} `.padEnd(200, "s"), to_reorder: 1, estimated_cost: 1 }));
    const full: ReorderFormOutput = {
      suppliers, supplier: suppliers[0].name, lead_time_days: 1, products, lines: products.slice(0, 50).map((p) => ({ code: p.code, quantity: 100_000 })),
      unmatched: [], more_products: false, currency: "PKR", approved_at_once_up_to: 0,
    };
    expect(resultSize(formText(full), full)).toBeGreaterThan(RESULT_BUDGET); // the control
    const fitted = fitToBudget(full);
    expect(resultSize(formText(fitted), fitted)).toBeLessThan(RESULT_BUDGET);
    expect(fitted.more_products).toBe(true);
    expect(fitted.products[0].code).toBe(products[0].code);
    expect(fitted.lines).toHaveLength(50);
  });
});
