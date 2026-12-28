import type { FORMATS } from "../../src/widgets/contracts";

// The company's own currency (its settings). Every result with amounts names it,
// and a page shows one company's data only, so the page sets it once, before it
// draws the result.
let currency = "PKR";
export function setCurrency(code: string): void {
  currency = code;
}

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = new Intl.NumberFormat("en-US");

export function formatMoney(amount: number | null | undefined): string {
  if (amount === null || amount === undefined) return "–";
  return `${currency} ${(Number.isInteger(amount) ? whole : cents).format(amount)}`;
}

// "2026-12-20" → "20 Dec 2026". The server has already worked out which day it
// is where the company is, so no time zone may move it.
export function formatDay(day: string | null): string {
  if (day === null || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return day ?? "–";
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function formatCount(value: number): string {
  return count.format(value);
}

// "2026-08" → "Aug 2026", for chart labels. Anything else is shown as it is.
export function formatMonth(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return date.toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
}

// "2026-08" → "Aug 26", for axis labels where space is short.
export function formatMonthShort(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return `${date.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })} ${match[1].slice(2)}`;
}

// How a library widget writes one value. The caller names the kind of value
// and never formats it itself, so an amount looks the same on every screen.
export type Format = (typeof FORMATS)[number];
export type Value = string | number | null | undefined;

export function formatValue(value: Value, format: Format = "text"): string {
  if (value === null || value === undefined || value === "") return "–";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "–";
    if (format === "money") return formatMoney(value);
    if (format === "count") return formatCount(value);
    if (format === "percent") return `${value}%`;
  }
  return format === "month" ? formatMonth(String(value)) : String(value);
}
