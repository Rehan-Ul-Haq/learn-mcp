// The dates behind a dashboard's period (step 19). The model names a period
// ("last_quarter"); the server works out the days, so "last quarter" can't
// depend on what a model thinks today is.
//
// Calendar months, quarters and years. Pure: no clock and no database. The
// caller passes in today's date in the company's time zone.

import { addMonths, monthsIn } from "../reports/period";
import { addDays } from "../sales/place-order";
import type { PeriodName } from "../widgets/contracts";

export interface DashboardPeriod {
  name: PeriodName;
  from: string; // YYYY-MM-DD, both included
  to: string;
  // How many calendar months it covers exactly, or null for part-months.
  months: number | null;
}

const UNITS = { month: 1, quarter: 3, year: 12 } as const;
const SHIFTS = { last: -1, this: 0, next: 1 } as const;

const monthOf = (day: string) => day.slice(0, 7);
const lastDayOf = (month: string) => addDays(`${addMonths(month, 1)}-01`, -1);
const daysFrom = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

function wholeMonths(name: PeriodName, firstMonth: string, months: number): DashboardPeriod {
  return { name, from: `${firstMonth}-01`, to: lastDayOf(addMonths(firstMonth, months - 1)), months };
}

export function namedPeriod(name: Exclude<PeriodName, "custom">, today: string): DashboardPeriod {
  const [shift, unit] = name.split("_") as [keyof typeof SHIFTS, keyof typeof UNITS];
  const length = UNITS[unit];
  const [year, month] = today.split("-");
  // The first month of the unit today is in: 1, 4, 7 or 10 for a quarter.
  const first = Math.floor((Number(month) - 1) / length) * length + 1;
  return wholeMonths(name, addMonths(`${year}-${String(first).padStart(2, "0")}`, SHIFTS[shift] * length), length);
}

export function customPeriod(from: string, to: string): DashboardPeriod {
  const whole = from.endsWith("-01") && to === lastDayOf(monthOf(to));
  return { name: "custom", from, to, months: whole ? monthsIn({ from: monthOf(from), to: monthOf(to) }) : null };
}

// Started, but not finished.
export const isRunning = (period: DashboardPeriod, today: string) => period.from <= today && today < period.to;

// The period to compare with: the one just before, of the same length. A
// period still running is compared with the same number of days, or the first
// week of a month would always look like a collapse. Null before it starts.
export function periodBefore(period: DashboardPeriod, today: string): { from: string; to: string } | null {
  if (period.from > today) return null;
  const end = addDays(period.from, -1);
  const running = isRunning(period, today);
  const days = daysFrom(period.from, running ? today : period.to);
  if (period.months === null) return { from: addDays(period.from, -days), to: end };
  const from = `${addMonths(monthOf(period.from), -period.months)}-01`;
  const sameDays = addDays(from, days - 1);
  return { from, to: running && sameDays < end ? sameDays : end };
}

// The months a chart of the period covers, first and last included.
export const monthsOf = (period: DashboardPeriod) => ({ from: monthOf(period.from), to: monthOf(period.to) });
