// One sales report the caller may see, as get_report_status and the dashboard
// (step 19) both show it. Read inside the caller's forTenant() transaction.
// Members see the reports they started; admins see any of their company's by
// its ID. The SQL decides (VISIBLE_REPORT_SQL), with the user and the role from
// the tenant context, never from input.

import type { DbClient } from "../db/client";
import type { TenantContext } from "../tenant/context";
import type { ReportLine } from "../widgets/contracts";
import { periodFromDates } from "./period";
import { VISIBLE_REPORT_SQL } from "./store";
import type { SalesReport } from "./totals";

export const REPORT_STATUSES = [
  "running",
  "awaiting_confirmation",
  "awaiting_approval",
  "published",
  "refused",
  "expired",
  "failed",
  "cancelled",
] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
// How many products and customers a summary shows; the full report has more.
export const SUMMARY_ROWS = 3;

interface StoredReport {
  report_id: string;
  year: number | null;
  period_from: string;
  period_to: string;
  status: ReportStatus;
  status_reason: string | null;
  current_step: string | null;
  started_by_me: boolean;
  approved_by_me: boolean | null;
  order_count: number | null;
  revenue: number | null;
  totals: SalesReport | null;
  started_at: string;
  published_at: string | null;
}
// The same, with its period as months ("2026-01" to "2026-06").
export type VisibleReport = StoredReport & { from_month: string; to_month: string };

// `reportId` null: the caller's own latest report.
export async function readReport(db: DbClient, ctx: Pick<TenantContext, "orgId" | "userId" | "role">, reportId: string | null): Promise<VisibleReport | null> {
  const { rows } = await db.query<StoredReport>(VISIBLE_REPORT_SQL, [ctx.orgId, reportId, ctx.userId, ctx.role === "admin"]);
  if (!rows[0]) return null;
  const { from, to } = periodFromDates(rows[0].period_from, rows[0].period_to);
  return { ...rows[0], from_month: from, to_month: to };
}

export interface ReportSummary {
  orders: number;
  units: number;
  revenue: number;
  best_month: ReportLine | null;
  top_products: ReportLine[];
  top_customers: ReportLine[];
}

// The finished report in a few lines, or null while it isn't built.
export function summaryOf({ totals }: Pick<VisibleReport, "totals">): ReportSummary | null {
  if (!totals) return null;
  return {
    orders: totals.orders,
    units: totals.units,
    revenue: totals.revenue,
    best_month: totals.orders > 0 ? [...totals.months].sort((a, b) => b.revenue - a.revenue)[0] : null,
    top_products: totals.products.slice(0, SUMMARY_ROWS),
    top_customers: totals.customers.slice(0, SUMMARY_ROWS),
  };
}
