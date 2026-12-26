// The dashboard's own arithmetic (step 19): dates, the trend, the forecast, the
// text answer, and what the period menu asks for. No database and no clock.

import { describe, expect, it } from "vitest";
import { forecast, trendPoints } from "../src/dashboard/months";
import { customPeriod, namedPeriod, periodBefore } from "../src/dashboard/period";
import { dashboardText, outsiderFieldsOf } from "../src/dashboard/text";
import { dashboardPart, type DashboardView, dashboardView, PERIOD_NAMES } from "../src/widgets/contracts";
import { partsToAskFor } from "../widgets/dashboard/parts";

const days = ({ from, to }: { from: string; to: string }) => `${from}..${to}`;

describe("the dates behind a period's name", () => {
  it.each([
    ["this_month", "2026-12-01..2026-12-31"],
    ["last_month", "2026-11-01..2026-11-30"],
    ["next_month", "2027-01-01..2027-01-31"],
    ["this_quarter", "2026-10-01..2026-12-31"],
    ["last_quarter", "2026-07-01..2026-09-30"],
    ["next_quarter", "2027-01-01..2027-03-31"],
    ["this_year", "2026-01-01..2026-12-31"],
    ["last_year", "2025-01-01..2025-12-31"],
  ] as const)("%s on 25 December 2026 is %s", (name, expected) => {
    expect(days(namedPeriod(name, "2026-12-25"))).toBe(expected);
  });

  it("crosses a year in January, and knows a leap February", () => {
    expect(days(namedPeriod("last_month", "2027-01-01"))).toBe("2026-12-01..2026-12-31");
    expect(days(namedPeriod("last_quarter", "2027-01-31"))).toBe("2026-10-01..2026-12-31");
    expect(days(namedPeriod("last_month", "2028-03-15"))).toBe("2028-02-01..2028-02-29");
  });

  it("knows whole months from part-months in a custom period", () => {
    expect(customPeriod("2026-11-01", "2026-11-30").months).toBe(1);
    expect(customPeriod("2026-01-01", "2026-06-30").months).toBe(6);
    expect(customPeriod("2026-11-01", "2026-11-29").months).toBeNull();
    expect(customPeriod("2026-11-02", "2026-11-30").months).toBeNull();
  });
});

describe("the period to compare with", () => {
  const today = "2026-12-25";
  it("is the one just before, of the same length", () => {
    expect(days(periodBefore(namedPeriod("last_quarter", today), today)!)).toBe("2026-04-01..2026-06-30");
    expect(days(periodBefore(customPeriod("2026-03-01", "2026-03-31"), today)!)).toBe("2026-02-01..2026-02-28");
    expect(days(periodBefore(customPeriod("2026-11-10", "2026-11-19"), today)!)).toBe("2026-10-31..2026-11-09");
  });

  it("is the same number of days while the period is still running", () => {
    expect(days(periodBefore(namedPeriod("this_month", today), today)!)).toBe("2026-11-01..2026-11-25");
    // 31 days into May, April has only 30.
    expect(days(periodBefore(namedPeriod("this_month", "2026-05-30"), "2026-05-30")!)).toBe("2026-04-01..2026-04-30");
    expect(days(periodBefore(namedPeriod("this_year", today), today)!)).toBe("2025-01-01..2025-12-25");
  });

  it("is the whole period on its last day, and nothing before it has begun", () => {
    expect(days(periodBefore(namedPeriod("this_month", "2026-12-31"), "2026-12-31")!)).toBe("2026-11-01..2026-11-30");
    expect(periodBefore(namedPeriod("next_month", today), today)).toBeNull();
  });
});

const revenue = new Map([["2026-02", 100], ["2026-03", 200], ["2026-04", 300], ["2026-06", 600], ["2026-07", 50], ["2026-08", 70], ["2026-09", 80]]);

describe("the trend", () => {
  it("shows a single month with five before it, marked as context, and a month with no sales as zero", () => {
    const points = trendPoints(revenue, { from: "2026-07", to: "2026-07" }, "2026-12");
    expect(points.map((p) => p.label)).toEqual(["2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07"]);
    expect(points.map((p) => p.value)).toEqual([100, 200, 300, 0, 600, 50]);
    expect(points.map((p) => p.context === true)).toEqual([true, true, true, true, true, false]);
  });

  it("leaves out months before the first sale, instead of showing them as zero", () => {
    expect(trendPoints(revenue, { from: "2026-04", to: "2026-04" }, "2026-12").map((p) => p.label)).toEqual(["2026-02", "2026-03", "2026-04"]);
  });

  it("stops at this month, and is empty with no sales", () => {
    expect(trendPoints(revenue, { from: "2026-01", to: "2026-12" }, "2026-09").at(-1)?.label).toBe("2026-09");
    expect(trendPoints(new Map(), { from: "2026-01", to: "2026-12" }, "2026-09")).toEqual([]);
  });

  it("covers at most 24 months, the latest ones", () => {
    const long = new Map([["2020-01", 1], ["2026-01", 1]]);
    const points = trendPoints(long, { from: "2020-01", to: "2026-01" }, "2026-12");
    expect([points.length, points.at(-1)?.label]).toEqual([24, "2026-01"]);
  });
});

describe("the forecast", () => {
  it("projects a past quarter from the three months before it, beside what was sold", () => {
    const found = forecast(revenue, { from: "2026-07", to: "2026-09" }, "2026-12")!;
    expect(found.basis).toEqual({ from: "2026-04", to: "2026-06" }); // 300, 0 and 600
    expect(found.monthly).toBe(300);
    expect(found.points).toEqual([
      { label: "2026-07", value: 50, projected: 300 },
      { label: "2026-08", value: 70, projected: 300 },
      { label: "2026-09", value: 80, projected: 300 },
    ]);
    expect(found.soFar).toEqual({ projected: 900, actual: 200, months: 3 });
  });

  it("projects the future from complete months only, with no sales shown yet", () => {
    const found = forecast(revenue, { from: "2026-11", to: "2026-12" }, "2026-10")!;
    expect(found.basis).toEqual({ from: "2026-07", to: "2026-09" }); // not October, which isn't over
    expect(found.points.map((p) => p.value)).toEqual([null, null]);
    expect(found.soFar).toBeNull();
  });

  it("counts only complete months in the comparison while the period is running", () => {
    const found = forecast(revenue, { from: "2026-08", to: "2026-10" }, "2026-09")!;
    expect(found.points.map((p) => p.value)).toEqual([70, 80, null]);
    expect(found.soFar).toMatchObject({ months: 1, actual: 70 });
  });

  it("refuses to guess without three months of history", () => {
    expect(forecast(revenue, { from: "2026-04", to: "2026-04" }, "2026-12")).toBeNull(); // sales began in February
    expect(forecast(new Map(), { from: "2026-04", to: "2026-04" }, "2026-12")).toBeNull();
  });
});

describe("the parts the model may choose", () => {
  it("are only the approved ones, with nothing added", () => {
    for (const good of [{ type: "kpi" }, { type: "chart", show: "trend" }, { type: "table", show: "draft", limit: 10 }, { type: "report", show: "import" }]) {
      expect(dashboardPart.safeParse(good).success, JSON.stringify(good)).toBe(true);
    }
    for (const bad of [
      { type: "form" }, { type: "html", html: "<b>x</b>" }, { type: "chart" }, { type: "chart", show: "profit" }, { type: "table", show: "trend" },
      { type: "kpi", title: "Mine" }, { type: "kpi", figures: [{ label: "Revenue", value: 1 }] }, { type: "table", show: "orders", org_id: "x" },
      { type: "table", show: "orders", limit: 11 },
    ]) {
      expect(dashboardPart.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

const kpi: DashboardView = { type: "kpi", title: "Headline figures", empty: "None.", figures: [{ label: "Revenue", value: 1500, format: "money", detail: "up 5% on the period before" }] };
const customers: DashboardView = { type: "chart", show: "customer", title: "Biggest customers", empty: "None.", points: [{ label: "Shop | one\n# Fake", value: 900, share: 60 }] };

describe("the answer in words", () => {
  it("has every part's figures, with other people's text kept on one line of its table", () => {
    const text = dashboardText({ title: "Last quarter", period: { name: "last_quarter", from: "2026-07-01", to: "2026-09-30" }, parts: [kpi, customers] });
    expect(text).toContain("Last quarter, 2026-07-01 to 2026-09-30.");
    expect(text).toContain("- Revenue: Rs 1500 (up 5% on the period before)");
    expect(text).toContain("| Shop \\| one # Fake | 900 | 60 |");
    expect(text).not.toMatch(/^# Fake/m);
  });

  it("points a one-month review at the orders it doesn't list, and no other dashboard", () => {
    const products: DashboardView = { type: "chart", show: "product", title: "Best-selling products", empty: "None.", points: [] };
    const review = (from: string, to: string, parts: DashboardView[]) => dashboardText({ title: "Sales", period: { name: "custom", from, to }, parts });
    expect(review("2026-11-01", "2026-11-30", [kpi, products, customers])).toMatch(/call list_orders with from 2026-11-01 and to 2026-11-30/);
    expect(review("2026-11-01", "2026-11-30", [kpi, products])).not.toContain("list_orders");
    expect(review("2026-07-01", "2026-09-30", [kpi, products, customers])).not.toContain("list_orders");
  });

  it("says what is empty, and names the fields other people wrote", () => {
    expect(dashboardText({ title: "T", period: null, parts: [{ ...customers, points: [] } as DashboardView] })).toContain("None.");
    expect(outsiderFieldsOf([kpi, customers])).toEqual(["customer names"]);
    expect(outsiderFieldsOf([kpi])).toEqual([]);
  });
});

describe("the period menu", () => {
  it("asks for the same parts again: the model's own list, or else what is on the screen", () => {
    const asked = [{ type: "chart", show: "product", limit: 3 }];
    expect(partsToAskFor({ period: "last_month", parts: asked }, [customers])).toEqual(asked);
    expect(partsToAskFor(null, [kpi, customers, null])).toEqual([{ type: "kpi" }, { type: "chart", show: "customer" }]);
    expect(partsToAskFor({}, [kpi]).every((part) => dashboardPart.safeParse(part).success)).toBe(true);
  });

  it("offers periods the server knows, and a part from a newer server doesn't parse as one of ours", () => {
    expect(PERIOD_NAMES).toHaveLength(9);
    expect(dashboardView.safeParse({ type: "map", title: "T" }).success).toBe(false);
  });
});
