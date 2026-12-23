// What the widgets do with a result before they draw anything (step 17, gap
// C). No browser and no database: how a widget looks is checked in a real
// browser, in VERIFICATION.md.

import { describe, expect, it } from "vitest";
import { MAX_LINES, MAX_QUANTITY } from "../src/sales/create-order";
import { MAX_DAYS_BACK } from "../src/sales/place-order";
import { listOrdersOutput } from "../src/widgets/contracts";
import { formatMonth, formatMonthShort, formatPeriod, formatRs } from "../widgets/shared/format";
import { parseResult, resultText, type ToolResult } from "../widgets/shared/result";
import orderFormSource from "../widgets/order-form/main.tsx?raw";

const order = { order_no: "IT-1", order_date: "2026-08-29", customer: "Test Mart", city: "Lahore", lines: 1, units: 2, total: 600 };
const text = (value: string) => ({ type: "text" as const, text: value });

describe("parseResult: what a widget accepts before drawing", () => {
  it("gives the data when the result has the tool's shape", () => {
    const result: ToolResult = { content: [text("1 order")], structuredContent: { orders: [order], next_cursor: null } };
    expect(parseResult(listOrdersOutput, result)).toEqual({ ok: true, data: { orders: [order], next_cursor: null } });
  });

  it("shows the tool's own words for an error result, never its data", () => {
    const result: ToolResult = { isError: true, content: [text("Too many calls."), text("Try again in 8 seconds.")], structuredContent: { orders: [order] } };
    expect(parseResult(listOrdersOutput, result)).toEqual({ ok: false, message: "Too many calls.\nTry again in 8 seconds." });
  });

  it("says something even when an error has no text", () => {
    expect(parseResult(listOrdersOutput, { isError: true, content: [] })).toEqual({ ok: false, message: "The tool reported an error." });
  });

  it("refuses a result in another shape, or with no data, instead of drawing nonsense", () => {
    for (const structuredContent of [undefined, {}, { orders: [{ ...order, total: "600" }], next_cursor: null }]) {
      const parsed = parseResult(listOrdersOutput, { content: [text("1 order")], structuredContent });
      expect(parsed).toMatchObject({ ok: false, message: expect.stringContaining("isn't in the shape this screen expects") });
    }
  });

  it("reads only the text blocks of a result", () => {
    expect(resultText({ content: [text("a"), { type: "image", data: "", mimeType: "image/png" }, text("b")] })).toBe("a\nb");
  });
});

describe("how amounts, months and periods are written", () => {
  it("shows a missing amount as a dash, and zero as zero", () => {
    expect([formatRs(null), formatRs(undefined), formatRs(0)]).toEqual(["–", "–", "Rs 0"]);
    expect(formatRs(21580.5)).toMatch(/^Rs 21,580\.5$/);
  });

  it("names the right month at both ends of a year, and leaves anything else as it is", () => {
    expect([formatMonth("2026-01"), formatMonth("2025-12")]).toEqual(["Jan 2026", "Dec 2025"]);
    expect(formatMonthShort("2026-08")).toBe("Aug 26");
    expect([formatMonth(""), formatMonthShort("August")]).toEqual(["", "August"]);
  });

  it("describes a period with either end open", () => {
    expect(formatPeriod()).toBe("all dates");
    expect(formatPeriod("2026-01-01")).toBe("2026-01-01 to the latest order");
    expect(formatPeriod(null, "2026-01-31")).toBe("the first order to 2026-01-31");
  });
});

// The form can't import the server's files (they would pull the database
// driver into a browser page), so it repeats create_order's limits. If they
// drift apart, the form offers an order the server then refuses.
describe("the order form's own limits", () => {
  it.each([
    ["MAX_LINES", MAX_LINES],
    ["MAX_QUANTITY", MAX_QUANTITY],
    ["MAX_DAYS_BACK", MAX_DAYS_BACK],
  ])("%s is the server's", (name, limit) => {
    const written = new RegExp(`const ${name} = ([\\d_]+);`).exec(orderFormSource)?.[1];
    expect(Number(written?.replaceAll("_", ""))).toBe(limit);
  });
});
