// The months a sales report covers (step 14). A period runs from one month to
// another, both included, written "YYYY-MM". In the database and the SQL it
// is two dates: the first day of the first month (period_from), and the first
// day of the month AFTER the last (period_to), so an order is in the period
// when period_from <= order_date < period_to (migration 0015).
//
// Pure: no clock, no database. The tools pass in the current month, so the
// same input always gives the same answer.

import { z } from "zod";

// The earliest month a report may start, matching the earliest order an
// import accepts (src/imports/consumer.ts).
export const EARLIEST_MONTH = "2000-01";
// The longest report one run builds (migration 0015 checks it too).
export const MAX_MONTHS = 24;
// A report longer than this asks its starter to confirm its size first: the
// task's input_required status, or confirm_large_report for clients without
// Tasks.
export const LARGE_REPORT_MONTHS = 12;

export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month written YYYY-MM, such as 2025-07.");

export interface Period {
  from: string; // "2025-07": the first month, included
  to: string; // "2026-12": the last month, included
}

export const periodSchema = z.strictObject({ from: monthSchema, to: monthSchema });

// How many months the period covers, both ends included.
export function monthsIn(period: Period): number {
  return monthIndex(period.to) - monthIndex(period.from) + 1;
}

// Every month of the period, in order, so the report shows a gap as a zero.
export function monthKeys(period: Period): string[] {
  const start = monthIndex(period.from);
  return Array.from({ length: monthsIn(period) }, (_, i) => monthFromIndex(start + i));
}

// The two dates the SQL takes: [from, to), as "YYYY-MM-DD".
export function periodDates(period: Period): { from: string; to: string } {
  return { from: `${period.from}-01`, to: `${monthFromIndex(monthIndex(period.to) + 1)}-01` };
}

export function periodOfYear(year: number): Period {
  return { from: `${year}-01`, to: `${year}-12` };
}

// The year, when the period is exactly January to December of it; else null.
export function calendarYear(period: Period): number | null {
  const year = Number(period.from.slice(0, 4));
  const whole = periodOfYear(year);
  return period.from === whole.from && period.to === whole.to ? year : null;
}

export function isLarge(period: Period): boolean {
  return monthsIn(period) > LARGE_REPORT_MONTHS;
}

// Why a period can't be reported on, or null when it can. `thisMonth` is the
// current month ("YYYY-MM"), from the caller.
export function periodProblem(period: Period, thisMonth: string): string | null {
  if (period.from > period.to) return `${period.from} is after ${period.to}: give the earlier month first.`;
  if (period.from < EARLIEST_MONTH) return `Reports start from ${EARLIEST_MONTH}; ${period.from} is too early.`;
  if (period.to > thisMonth) return `${period.to} hasn't started yet, so it has no sales. End the report at ${thisMonth} or earlier.`;
  if (monthsIn(period) > MAX_MONTHS) {
    return `${describePeriod(period)} is ${monthsIn(period)} months; one report covers at most ${MAX_MONTHS}. Split it into two reports.`;
  }
  return null;
}

// "2024" for a calendar year, otherwise "July 2025 to December 2026 (18 months)".
export function describePeriod(period: Period): string {
  const [fromYear, fromMonth] = period.from.split("-");
  if (fromMonth === "01" && period.to === `${fromYear}-12`) return fromYear;
  const months = monthsIn(period);
  if (months === 1) return monthName(period.from);
  return `${monthName(period.from)} to ${monthName(period.to)} (${months} months)`;
}

// The period stored as dates (period_from, period_to exclusive) turned back
// into months. Postgres hands dates back as "YYYY-MM-DD" text in our queries.
export function periodFromDates(from: string, toExclusive: string): Period {
  return { from: from.slice(0, 7), to: monthFromIndex(monthIndex(toExclusive.slice(0, 7)) - 1) };
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function monthName(month: string): string {
  const [year, m] = month.split("-");
  return `${MONTH_NAMES[Number(m) - 1]} ${year}`;
}

// The month `count` months after this one (before it, when negative).
export function addMonths(month: string, count: number): string {
  return monthFromIndex(monthIndex(month) + count);
}

// Months counted from year 0, so two months can be subtracted.
function monthIndex(month: string): number {
  const [year, m] = month.split("-").map(Number);
  return year * 12 + (m - 1);
}

function monthFromIndex(index: number): string {
  const year = Math.floor(index / 12);
  return `${String(year).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}
