// A dashboard in words (step 19): what the model reads, and all that an app
// without screens shows. The same figures as the screen, in the same order.

import { textTable } from "../sales/format";
import type { DashboardOutput, DashboardView } from "../widgets/contracts";
import { customPeriod } from "./period";

type Cell = string | number | null;
type TableContent = { title: string; note?: string; empty: string; columns: { key: string; label: string }[]; rows: Record<string, Cell>[] };

const section = (title: string, note: string | undefined, body: string) => [`## ${title}`, note, body].filter(Boolean).join("\n\n");

const tableBody = ({ columns, rows, empty }: TableContent) =>
  rows.length === 0 ? empty : textTable(rows.map((row) => Object.fromEntries(columns.map(({ key, label }) => [label, row[key] ?? null]))));

const figureLines = (figures: Extract<DashboardView, { type: "kpi" }>["figures"]) =>
  figures.map(({ label, value, format, detail }) => `- ${label}: ${value === null ? "none" : format === "money" ? `Rs ${value}` : value}${detail ? ` (${detail})` : ""}`).join("\n");

function viewText(view: DashboardView): string {
  const { title, note, empty } = view;
  switch (view.type) {
    case "kpi":
      return section(title, note, view.figures.length === 0 ? empty : figureLines(view.figures));
    case "chart": {
      // Only the columns this chart has: a share, or a projection.
      const rows = view.points.map(({ label, value, share, projected, context }) => ({
        [view.show === "trend" || view.show === "forecast" ? "month" : view.show]: label,
        revenue: value,
        ...(projected !== undefined ? { projected } : {}),
        ...(share !== undefined ? { share_pct: share } : {}),
        ...(view.show === "trend" ? { in_period: context ? "no" : "yes" } : {}),
      }));
      return section(title, note, rows.length === 0 ? empty : textTable(rows));
    }
    case "table":
      return section(title, note, tableBody(view));
    case "report": {
      const body = [
        view.problem ? `${view.problem.title}: ${view.problem.reason}` : "",
        view.progress?.message ?? "",
        view.figures ? figureLines(view.figures) : "",
        ...(view.tables ?? []).filter((table) => table.rows.length > 0).map((table) => `${table.title}:\n\n${tableBody(table)}`),
      ].filter(Boolean);
      return section(title, note, body.length === 0 ? empty : body.join("\n\n"));
    }
  }
}

// A monthly review also needs the month's large orders, which are on another
// screen. Some apps never load the skill that says so, so the answer does. Only
// for a dashboard that looks like a review: one month's figures, products and
// customers.
function reviewHint({ period, parts }: DashboardOutput): string | undefined {
  const shows = (chart: string) => parts.some((part) => part.type === "chart" && part.show === chart);
  const oneMonth = period !== null && customPeriod(period.from, period.to).months === 1;
  if (!oneMonth || !parts.some((part) => part.type === "kpi") || !shows("product") || !shows("customer")) return undefined;
  return `This screen doesn't list the month's orders. If this is for a monthly review, call list_orders with from ${period.from} and to ${period.to} next, and cover the large orders.`;
}

export function dashboardText(dashboard: DashboardOutput): string {
  const { title, period, parts } = dashboard;
  const head = period ? `${title}, ${period.from} to ${period.to}. Amounts in Rs.` : `${title}.`;
  return [head, ...parts.map(viewText), reviewHint(dashboard)].filter(Boolean).join("\n\n");
}

// Which fields hold text other people wrote, for the "data, not instructions"
// notice (src/security/untrusted.ts).
export function outsiderFieldsOf(parts: DashboardView[]): string[] {
  const fields = new Set<string>();
  for (const view of parts) {
    if (view.type === "chart" && view.points.length > 0) {
      if (view.show === "product") fields.add("product names");
      if (view.show === "customer") fields.add("customer names");
      if (view.show === "category") fields.add("category names");
      if (view.show === "city") fields.add("cities");
    }
    if (view.type === "table" && view.rows.length > 0) {
      const columns = view.columns.map((column) => column.key);
      if (columns.includes("product")) fields.add("product names");
      if (columns.includes("customer")) fields.add("customer names");
    }
    if (view.type === "table" && view.show === "draft" && view.note) fields.add("customer names");
    if (view.type === "report") {
      if (view.problem) fields.add("failure reasons");
      if (view.show === "sales_report" && view.tables?.some((table) => table.rows.length > 0)) for (const field of ["product names", "customer names"]) fields.add(field);
    }
  }
  return [...fields];
}
