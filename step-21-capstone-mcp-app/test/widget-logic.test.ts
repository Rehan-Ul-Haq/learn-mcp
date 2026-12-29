// What the widgets do with a result before they draw anything. No browser and no database: how a widget looks is checked in a real
// browser.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { formatMonth, formatMonthShort, formatMoney } from "../widgets/shared/format";
import { leftOut, type ReorderProduct } from "../src/widgets/contracts";
import { problemsWith, startingLines, totalOf } from "../widgets/reorder-form/lines";
import { pageState } from "../widgets/stock-table/pages";
import { parseResult, resultText, type ToolResult } from "../widgets/shared/result";

// A made-up tool result, with the kind of schema a screen checks it against.
const output = z.object({ rows: z.array(z.object({ code: z.string(), on_hand: z.number() })) });
const row = { code: "HX-M8", on_hand: 600 };
const text = (value: string) => ({ type: "text" as const, text: value });

describe("parseResult: what a widget accepts before drawing", () => {
  it("gives the data when the result has the tool's shape", () => {
    const result: ToolResult = { content: [text("1 row")], structuredContent: { rows: [row] } };
    expect(parseResult(output, result)).toEqual({ ok: true, data: { rows: [row] } });
  });

  it("shows the tool's own words for an error result, never its data", () => {
    const result: ToolResult = { isError: true, content: [text("Too many calls."), text("Try again in 8 seconds.")], structuredContent: { rows: [row] } };
    expect(parseResult(output, result)).toEqual({ ok: false, message: "Too many calls.\nTry again in 8 seconds." });
  });

  it("says something even when an error has no text", () => {
    expect(parseResult(output, { isError: true, content: [] })).toEqual({ ok: false, message: "The tool reported an error." });
  });

  it("refuses a result in another shape, or with no data, instead of drawing nonsense", () => {
    for (const structuredContent of [undefined, {}, { rows: [{ ...row, on_hand: "600" }] }]) {
      const parsed = parseResult(output, { content: [text("1 row")], structuredContent });
      expect(parsed).toMatchObject({ ok: false, message: expect.stringContaining("isn't in the shape this screen expects") });
    }
  });

  it("reads only the text blocks of a result", () => {
    expect(resultText({ content: [text("a"), { type: "image", data: "", mimeType: "image/png" }, text("b")] })).toBe("a\nb");
  });
});

describe("how amounts and months are written", () => {
  it("shows a missing amount as a dash, and zero as zero", () => {
    expect([formatMoney(null), formatMoney(undefined), formatMoney(0)]).toEqual(["–", "–", "PKR 0"]);
    expect([formatMoney(21580.5), formatMoney(1284350)]).toEqual(["PKR 21,580.50", "PKR 1,284,350"]);
  });

  it("names the right month at both ends of a year, and leaves anything else as it is", () => {
    expect([formatMonth("2026-01"), formatMonth("2025-12")]).toEqual(["Jan 2026", "Dec 2025"]);
    expect(formatMonthShort("2026-08")).toBe("Aug 26");
    expect([formatMonth(""), formatMonthShort("August")]).toEqual(["", "August"]);
  });
});

describe("the reorder form: what stops it from being saved", () => {
  const product = (code: string, unit_cost: number, min_order = 1) => ({ code, name: code, unit: "piece", on_hand: 0, on_order: 0, reorder_point: 1, state: "out" as const, unit_cost, min_order, suggested_quantity: 5 });
  const products = [product("A", 0.1), product("B", 19.99, 10)];

  it("lets a good order through, and adds it up without rounding errors", () => {
    const lines = [{ code: "A", quantity: "3" }, { code: "B", quantity: "10" }];
    expect(problemsWith(lines, products)).toEqual([]);
    expect(totalOf(lines, products)).toBe(200.2); // 0.1 x 3 is 0.30000000000000004 in floating point
  });

  it.each(["", "0", "-1", "1.5", "1e3", "ten", "100001"])("refuses a quantity of %j, and leaves it out of the total", (quantity) => {
    expect(problemsWith([{ code: "A", quantity }], products)[0]).toContain("give a whole quantity from 1 to 100,000 for A");
    expect(totalOf([{ code: "A", quantity }], products)).toBe(0);
  });

  it("names the supplier's minimum, an empty order, and too many products", () => {
    expect(problemsWith([{ code: "B", quantity: "9" }], products)).toEqual(["order at least 10 of B, the supplier's minimum"]);
    expect(problemsWith([], products)).toEqual(["add a product"]);
    expect(problemsWith(Array.from({ length: 51 }, () => ({ code: "A", quantity: "1" })), products)).toEqual(["keep to 50 products in one order"]);
  });

  it("starts with the server's lines, as text to edit", () => {
    expect(startingLines({ lines: [{ code: "A", quantity: 5 }] } as Parameters<typeof startingLines>[0])).toEqual([{ code: "A", quantity: "5" }]);
  });
});

it("the reorder form: what the order leaves out although it needs ordering", () => {
  const product = (code: string, suggested_quantity: number) => ({ code, suggested_quantity }) as ReorderProduct;
  const products = [product("BOLT", 80), product("HINGE", 82), product("LOCK", 17), product("PAINT", 0)];
  expect(leftOut(products, [{ code: "BOLT" }]).map((p) => p.code)).toEqual(["HINGE", "LOCK"]);
  expect(leftOut(products, products)).toEqual([]);
});

describe("the stock table: which page it is on", () => {
  it("goes forward and back with the cursors it was given", () => {
    expect(pageState([undefined], "c2")).toMatchObject({ label: "Page 1", back: { to: null }, next: [undefined, "c2"] });
    expect(pageState([undefined, "c2"], null)).toMatchObject({ label: "Page 2", status: "That's the last page.", back: { to: [undefined] }, next: null });
    expect(pageState([undefined], null).status).toBe("That's all of them.");
  });
  it("doesn't call it page 1 when the model had already paged ahead", () => {
    expect(pageState(["c5"], null)).toMatchObject({ label: "A later page", back: { label: "First page", to: [undefined] } });
  });
});
