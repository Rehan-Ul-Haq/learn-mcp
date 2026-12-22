// A sales report's numbers: what one page of orders adds up to (a page step's
// saved result), and how the pages are merged into the finished report (the
// "add up totals" step).
//
// mergePages is pure: the same pages always give the same report, with no
// clock, no randomness and no database. That is what makes its step safe to
// run again. Money is counted in paisa (whole numbers), so the sums are exact
// however many pages there are; rupees appear only at the very end.

import { monthKeys, type Period } from "./period";

// One group's numbers within a page (a month, a product or a customer).
export interface PartialRow {
  key: string; // "2026-03", or a product or customer ID (internal, never shown)
  name: string; // what the report shows: the month, product name or customer name
  orders: number;
  units: number;
  cents: number;
}

// What one page step returns. A few KB even for a page of 200 orders.
export interface PageTotals {
  orders: number;
  // Where the next page starts; null when this page was the last.
  next: { date: string; no: string } | null;
  months: PartialRow[];
  products: PartialRow[];
  customers: PartialRow[];
}

// How many products and customers the report keeps, biggest revenue first.
// The rest are summed into "others", so the report stays small whatever the
// company's size.
export const TOP_ROWS = 20;

export interface ReportLine {
  name: string;
  orders: number;
  units: number;
  revenue: number; // rupees, two decimals
}

export interface SalesReport {
  period: Period; // the months it covers, both included (step 14; step 13 had only a year)
  orders: number;
  units: number;
  revenue: number;
  months: ReportLine[]; // every month of the period, in order, including months with no sales
  products: ReportLine[]; // the top TOP_ROWS by revenue
  customers: ReportLine[]; // the top TOP_ROWS by revenue
  product_count: number; // how many products sold at all
  customer_count: number; // how many customers bought at all
  other_products_revenue: number; // revenue of products outside the top list
  other_customers_revenue: number;
}

export function mergePages(period: Period, pages: PageTotals[]): SalesReport {
  const months = sumRows(pages.flatMap((p) => p.months));
  const products = sumRows(pages.flatMap((p) => p.products));
  const customers = sumRows(pages.flatMap((p) => p.customers));

  // Every month of the period, so the report shows a gap as a zero.
  const byMonth = new Map(months.map((m) => [m.key, m]));
  const allMonths = monthKeys(period).map((key) => byMonth.get(key) ?? { key, name: key, orders: 0, units: 0, cents: 0 });

  const ranked = (rows: PartialRow[]) =>
    [...rows].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  const topProducts = ranked(products).slice(0, TOP_ROWS);
  const topCustomers = ranked(customers).slice(0, TOP_ROWS);
  const total = (rows: PartialRow[], field: "orders" | "units" | "cents") => rows.reduce((n, r) => n + r[field], 0);

  return {
    period,
    // Each order is in exactly one month, so the months add up to the period.
    orders: total(allMonths, "orders"),
    units: total(allMonths, "units"),
    revenue: rupees(total(allMonths, "cents")),
    months: allMonths.map(line),
    products: topProducts.map(line),
    customers: topCustomers.map(line),
    product_count: products.length,
    customer_count: customers.length,
    other_products_revenue: rupees(total(products, "cents") - total(topProducts, "cents")),
    other_customers_revenue: rupees(total(customers, "cents") - total(topCustomers, "cents")),
  };
}

// Adds up rows with the same key. A customer's orders can fall on several
// pages, so their partial counts meet here. (An order is never split across
// pages, so a group's order counts can simply be added.)
function sumRows(rows: PartialRow[]): PartialRow[] {
  const sums = new Map<string, PartialRow>();
  for (const row of rows) {
    const sum = sums.get(row.key);
    if (sum) {
      sum.orders += row.orders;
      sum.units += row.units;
      sum.cents += row.cents;
    } else {
      sums.set(row.key, { ...row });
    }
  }
  return [...sums.values()];
}

function line(row: PartialRow): ReportLine {
  return { name: row.name, orders: row.orders, units: row.units, revenue: rupees(row.cents) };
}

function rupees(cents: number): number {
  return cents / 100;
}
