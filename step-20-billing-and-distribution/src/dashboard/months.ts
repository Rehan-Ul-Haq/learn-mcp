// The two charts that run over months: the trend and the forecast (step 19).
// Pure arithmetic on revenue by month, so test/dashboard-numbers.test.ts can
// check it without a database.

import { addMonths, describePeriod, monthKeys, monthsIn } from "../reports/period";
import type { ChartPoint } from "../widgets/contracts";

// Revenue by month ("2026-07" → 104500). A month with no sales isn't in it.
export type Revenue = ReadonlyMap<string, number>;
export interface Months {
  from: string;
  to: string;
}

export const MAX_TREND_MONTHS = 24;
const MIN_TREND_MONTHS = 6;
// Months of history the charts may look at: one query's worth of rows.
export const HISTORY_MONTHS = 60;

const earlier = (a: string, b: string) => (a < b ? a : b);
const first = (revenue: Revenue) => [...revenue.keys()].sort()[0];

// The period's months, with enough months before it to see a trend: one month
// alone would be one bar. The months outside the period are marked as context.
export function trendPoints(revenue: Revenue, period: Months, thisMonth: string): ChartPoint[] {
  const to = earlier(period.to, thisMonth);
  let from = earlier(period.from, addMonths(to, 1 - MIN_TREND_MONTHS));
  if (monthsIn({ from, to }) > MAX_TREND_MONTHS) from = addMonths(to, 1 - MAX_TREND_MONTHS);
  const start = first(revenue);
  if (start === undefined || start > to) return [];
  return (
    monthKeys({ from, to })
      // Months before the company's first sale aren't months of zero sales.
      .filter((month) => month >= start || month >= period.from)
      .map((month) => ({ label: month, value: revenue.get(month) ?? 0, ...(month < period.from ? { context: true } : {}) }))
  );
}

export const FORECAST_BASIS = 3;
export const MAX_FORECAST_MONTHS = 12;

export interface Forecast {
  points: ChartPoint[];
  monthly: number;
  basis: Months;
  basisText: string;
  // For the months that have started: projected and actual, side by side.
  soFar: { projected: number; actual: number; months: number } | null;
}

// A simple projection: every month of the period gets the average of the three
// latest complete months before it. For a period in the past, that is what
// this rule would have said then, beside what was really sold. It knows
// nothing about seasons or orders already promised, and says so on the screen.
//
// Null when the company wasn't selling yet in all three months: an average
// over months before its first sale would be too low and look certain.
export function forecast(revenue: Revenue, period: Months, thisMonth: string): Forecast | null {
  const to = addMonths(earlier(period.from, thisMonth), -1);
  const basis = { from: addMonths(to, 1 - FORECAST_BASIS), to };
  const start = first(revenue);
  if (start === undefined || start > basis.from) return null;
  const total = monthKeys(basis).reduce((sum, month) => sum + (revenue.get(month) ?? 0), 0);
  const monthly = Math.round((100 * total) / FORECAST_BASIS) / 100;

  const points = monthKeys(period).map((month) => ({
    label: month,
    value: month <= thisMonth ? (revenue.get(month) ?? 0) : null, // not there yet
    projected: monthly,
  }));
  const complete = points.filter((point) => point.label < thisMonth);
  return {
    points,
    monthly,
    basis,
    basisText: describePeriod(basis),
    soFar:
      complete.length === 0
        ? null
        : {
            projected: Math.round(100 * monthly * complete.length) / 100,
            actual: Math.round(100 * complete.reduce((sum, point) => sum + (point.value ?? 0), 0)) / 100,
            months: complete.length,
          },
  };
}
