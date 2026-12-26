import type { FORMATS } from "../../src/widgets/contracts";

// Amounts are Pakistani rupees, as in every tool's text answer.
const rupees = new Intl.NumberFormat("en-PK", { maximumFractionDigits: 2 });
const count = new Intl.NumberFormat("en-PK");

export function formatRs(amount: number | null | undefined): string {
  return amount === null || amount === undefined ? "–" : `Rs ${rupees.format(amount)}`;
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

// A filter range in words, for captions.
export function formatPeriod(from?: unknown, to?: unknown): string {
  const f = typeof from === "string" ? from : null;
  const t = typeof to === "string" ? to : null;
  if (!f && !t) return "all dates";
  return `${f ?? "the first order"} to ${t ?? "the latest order"}`;
}

// How a library widget writes one value. The caller names the kind of value
// and never formats it itself, so an amount looks the same on every screen.
export type Format = (typeof FORMATS)[number];
export type Value = string | number | null | undefined;

export function formatValue(value: Value, format: Format = "text"): string {
  if (value === null || value === undefined || value === "") return "–";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "–";
    if (format === "money") return formatRs(value);
    if (format === "count") return formatCount(value);
    if (format === "percent") return `${value}%`;
  }
  return format === "month" ? formatMonth(String(value)) : String(value);
}
