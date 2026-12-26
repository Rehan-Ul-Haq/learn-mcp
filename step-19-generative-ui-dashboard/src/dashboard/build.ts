// Fills a dashboard's parts with the caller's company's data (step 19).
//
// The model chose the parts and the period, and nothing else. Everything here
// comes from the queries the other tools already use, reviewed once: the ten
// questions (src/sales/questions.ts), the order list, the import and report
// status. So the dashboard and those tools can't disagree about a figure, and
// there is no SQL of its own to get wrong.
//
// All of a dashboard's sales figures are read in one forTenant() transaction,
// so they describe one moment and one company. The draft comes from the user's
// own Durable Object, named from the verified token.

import type { DbClient } from "../db/client";
import { forTenant } from "../db/tenant";
import { readImport } from "../imports/status";
import { addMonths, describePeriod } from "../reports/period";
import { readReport, summaryOf } from "../reports/status";
import { LAPSED_AFTER_DAYS, type QuestionName, QUESTIONS } from "../sales/questions";
import { LIST_ORDERS_SQL } from "../sales/orders";
import { errorForLog } from "../security/log";
import { oneLine, quoted } from "../security/untrusted";
import type { Draft } from "../state/draft";
import { userState } from "../state/user-state-client";
import type { TenantContext } from "../tenant/context";
import { getPlaybook } from "../tenant/playbook";
import type { DashboardPart, DashboardView, Figure } from "../widgets/contracts";
import { forecast, HISTORY_MONTHS, type Revenue, trendPoints } from "./months";
import { type DashboardPeriod, isRunning, monthsOf, periodBefore } from "./period";

export const DEFAULT_PART_ROWS = 5;

type Row = Record<string, string | number | null>;
type View<T extends DashboardView["type"]> = Extract<DashboardView, { type: T }>;
interface Totals {
  orders: number;
  revenue: number;
  average_order_value: number | null;
  largest_order: number | null;
}

// Whether a part shows the company's sales for a period (and so needs one).
export const needsPeriod = (part: DashboardPart) => part.type === "kpi" || part.type === "chart" || (part.type === "table" && part.show !== "draft");

export async function buildDashboard(ctx: TenantContext, parts: DashboardPart[], period: DashboardPeriod | null, today: string): Promise<DashboardView[]> {
  const wantsDraft = parts.some((part) => part.type === "table" && part.show === "draft");
  const wantsDatabase = parts.some((part) => needsPeriod(part) || part.type === "report");
  // The playbook (for the target) and the draft have stores of their own.
  const [target, draft] = await Promise.all([
    parts.some((part) => part.type === "kpi") ? getPlaybook(ctx).then((playbook) => playbook?.monthly_target ?? 0) : 0,
    wantsDraft ? readDraft(ctx) : null,
  ]);
  const build = async (db: DbClient | null): Promise<DashboardView[]> => {
    const views: DashboardView[] = [];
    const sales = db && period ? new Sales(db, ctx.orgId, period, today) : null;
    for (const part of parts) {
      if (part.type === "table" && part.show === "draft") views.push(draftTable(draft));
      else if (part.type === "report") views.push(part.show === "import" ? await importReport(db!, ctx) : await salesReport(db!, ctx));
      else if (part.type === "kpi") views.push(await sales!.kpi(target));
      else if (part.type === "chart") views.push(await sales!.chart(part.show, part.limit ?? DEFAULT_PART_ROWS));
      else views.push(onlyShown(await sales!.table(part.show as Exclude<typeof part.show, "draft">, part.limit ?? DEFAULT_PART_ROWS)));
    }
    return views;
  };
  return wantsDatabase ? forTenant(ctx, build) : build(null);
}

// ---- the parts that show sales ------------------------------------------------

// Money and percentages in words, for notes and details.
const rupees = (amount: number) => `Rs ${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const percent = (part: number, whole: number) => Math.round((1000 * part) / whole) / 10;

function change(now: number, before: number): string | undefined {
  if (before === 0) return undefined; // nothing to compare with
  const difference = percent(now - before, before);
  return difference === 0 ? "same as the period before" : `${difference > 0 ? "up" : "down"} ${Math.abs(difference)}% on the period before`;
}

// Says why there is no comparison, so the model doesn't work out its own.
function comparisonNote(compared: { from: string; to: string } | null, covered: boolean, ordersBefore: number): string | undefined {
  if (!compared) return undefined;
  if (!covered) return `No comparison with the period before: your records don't cover all of ${compared.from} to ${compared.to}.`;
  return ordersBefore > 0 ? `Compared with ${compared.from} to ${compared.to}.` : undefined;
}

const RANKINGS = {
  product: { question: "top_products", title: "Best-selling products" },
  customer: { question: "top_customers", title: "Biggest customers" },
  category: { question: "revenue_by_category", title: "Revenue by category" },
  city: { question: "revenue_by_city", title: "Revenue by city" },
} as const satisfies Record<string, { question: QuestionName; title: string }>;

const NO_SALES = "No sales in this period.";

// One company's sales for one period. Two parts often need the same query (the
// totals, the months), so each runs once: every query is a trip to the database.
class Sales {
  #totals: Promise<Totals> | undefined;
  #revenue: Promise<Revenue> | undefined;
  readonly #thisMonth: string;

  constructor(
    private readonly db: DbClient,
    private readonly orgId: string,
    private readonly period: DashboardPeriod,
    private readonly today: string,
  ) {
    this.#thisMonth = today.slice(0, 7);
  }

  async #ask<T extends object = Row>(question: QuestionName, from: string | null, to: string | null, limit: number): Promise<T[]> {
    return (await this.db.query<T>(QUESTIONS[question].sql, [this.orgId, from, to, limit])).rows;
  }

  async #totalsOf(from: string, to: string): Promise<Totals> {
    return (await this.#ask<Totals>("average_order_value", from, to, 1))[0];
  }

  // Whether the company had an order on or before this day.
  async #recordsReachBackTo(day: string): Promise<boolean> {
    return (await this.#ask<Totals>("average_order_value", null, day, 1))[0].orders > 0;
  }

  #periodTotals(): Promise<Totals> {
    return (this.#totals ??= this.#totalsOf(this.period.from, this.period.to));
  }

  // Five years of months, up to the period's last month or this one.
  #months(): Promise<Revenue> {
    return (this.#revenue ??= (async () => {
      const last = monthsOf(this.period).to;
      const to = last < this.#thisMonth ? last : this.#thisMonth;
      const from = `${addMonths(to, 1 - HISTORY_MONTHS)}-01`;
      const rows = await this.#ask<{ month: string; revenue: number }>("monthly_revenue", from, `${to}-${lastDay(to)}`, HISTORY_MONTHS);
      return new Map(rows.map((row) => [row.month, row.revenue]));
    })());
  }

  async kpi(monthlyTarget: number): Promise<View<"kpi">> {
    const { months } = this.period;
    const totals = await this.#periodTotals();
    const compared = totals.orders > 0 ? periodBefore(this.period, this.today) : null;
    // Records that start partway through the earlier period would make any
    // later one look like huge growth, so then there is no comparison at all.
    const covered = compared !== null && (await this.#recordsReachBackTo(compared.from));
    const before = covered ? await this.#totalsOf(compared.from, compared.to) : null;
    const figures: Figure[] =
      totals.orders === 0
        ? []
        : [
            { label: "Revenue", value: totals.revenue, format: "money", detail: before ? change(totals.revenue, before.revenue) : undefined },
            { label: "Orders", value: totals.orders, format: "count", detail: before ? change(totals.orders, before.orders) : undefined },
            { label: "Average order", value: totals.average_order_value, format: "money", detail: before ? change(totals.average_order_value ?? 0, before.average_order_value ?? 0) : undefined },
            { label: "Largest order", value: totals.largest_order, format: "money" },
          ];
    // A monthly target says nothing about ten days, so only for whole months.
    if (figures.length > 0 && monthlyTarget > 0 && months !== null) {
      const target = monthlyTarget * months;
      figures.push({ label: "Target", value: target, format: "money", detail: `${percent(totals.revenue, target)}% reached${isRunning(this.period, this.today) ? " so far" : ""}` });
    }
    return {
      type: "kpi",
      title: "Headline figures",
      note: comparisonNote(compared, covered, before?.orders ?? 0),
      empty: NO_SALES,
      figures,
    };
  }

  async chart(show: View<"chart">["show"], limit: number): Promise<View<"chart">> {
    if (show === "trend") {
      const points = trendPoints(await this.#months(), monthsOf(this.period), this.#thisMonth);
      const notes = [
        points.some((point) => point.context) ? "Paler months are before the period." : "",
        points.at(-1)?.label === this.#thisMonth ? "This month isn't over yet." : "",
      ];
      return { type: "chart", show, title: "Revenue by month", note: notes.filter(Boolean).join(" ") || undefined, empty: "No sales yet.", points };
    }
    if (show === "forecast") return this.#forecast();

    const { question, title } = RANKINGS[show];
    const rows = await this.#ask(question, this.period.from, this.period.to, limit + 1);
    const { revenue } = await this.#periodTotals();
    const points = rows.slice(0, limit).map((row) => ({
      label: String(row[show] ?? "–"),
      value: Number(row.revenue),
      share: revenue > 0 ? percent(Number(row.revenue), revenue) : 0,
    }));
    return { type: "chart", show, title, note: rows.length > limit ? `The top ${limit}.` : undefined, empty: NO_SALES, points };
  }

  async #forecast(): Promise<View<"chart">> {
    const found = forecast(await this.#months(), monthsOf(this.period), this.#thisMonth);
    const base = { type: "chart", show: "forecast", title: "Sales forecast", empty: "Not enough sales history: a forecast needs three complete months before the period." } as const;
    if (!found) return { ...base, points: [] };
    const { monthly, basisText, soFar, points } = found;
    return {
      ...base,
      note:
        `Simple projection: ${rupees(monthly)} a month, the average of ${basisText}. It ignores seasons and known orders.` +
        (soFar ? ` Over the ${soFar.months} complete ${soFar.months === 1 ? "month" : "months"}: ${rupees(soFar.actual)} sold, ${rupees(soFar.projected)} projected.` : ""),
      points,
    };
  }

  async table(show: Exclude<View<"table">["show"], "draft">, limit: number): Promise<View<"table">> {
    const { from, to } = this.period;
    const more = (rows: Row[]) => (rows.length > limit ? `The first ${limit}; there are more.` : undefined);
    switch (show) {
      case "orders": {
        const { rows } = await this.db.query<Row>(LIST_ORDERS_SQL, [this.orgId, from, to, null, null, null, null, limit + 1]);
        return {
          type: "table", show, title: "Latest orders", note: more(rows), empty: "No orders in this period.",
          columns: [
            { key: "order_no", label: "Order", format: "text" },
            { key: "order_date", label: "Date", format: "text" },
            { key: "customer", label: "Customer", format: "text", wrap: true },
            { key: "total", label: "Total", format: "money" },
          ],
          rows: rows.slice(0, limit),
        };
      }
      case "slow_products": {
        const rows = await this.#ask("slow_products", from, to, limit + 1);
        return {
          type: "table", show, title: "Slowest-selling products", note: more(rows), empty: "Your company has no products yet.",
          columns: [
            { key: "product", label: "Product", format: "text", wrap: true },
            { key: "units", label: "Units", format: "count" },
            { key: "revenue", label: "Revenue", format: "money" },
            { key: "last_sold", label: "Last sold", format: "text" },
          ],
          rows: rows.slice(0, limit),
        };
      }
      case "lapsed_customers": {
        // Who has gone quiet needs every order up to the period's end: within
        // one month, nobody could have been quiet for 60 days.
        const rows = await this.#ask("lapsed_customers", null, to, limit + 1);
        const asOf = rows[0]?.as_of;
        return {
          type: "table", show, title: "Customers who stopped ordering", empty: `Nobody: every customer ordered in the last ${LAPSED_AFTER_DAYS} days.`,
          note: asOf ? [`No order for over ${LAPSED_AFTER_DAYS} days before ${asOf}. Revenue is all they ever bought.`, more(rows)].filter(Boolean).join(" ") : undefined,
          columns: [
            { key: "customer", label: "Customer", format: "text", wrap: true },
            { key: "last_order", label: "Last order", format: "text" },
            { key: "days_since_last_order", label: "Days ago", format: "count" },
            { key: "revenue", label: "Revenue", format: "money" },
          ],
          rows: rows.slice(0, limit),
        };
      }
      case "repeat_customers":
        return {
          type: "table", show, title: "One-time and repeat customers", empty: NO_SALES,
          columns: [
            { key: "segment", label: "Customers who placed", format: "text", wrap: true },
            { key: "customers", label: "Customers", format: "count" },
            { key: "revenue", label: "Revenue", format: "money" },
            { key: "revenue_share_pct", label: "Share", format: "percent" },
          ],
          rows: await this.#ask("repeat_customers", from, to, limit),
        };
      case "price_changes": {
        const rows = await this.#ask("price_changes", from, to, limit + 1);
        return {
          type: "table", show, title: "Price changes", note: more(rows), empty: "No prices changed in this period.",
          columns: [
            { key: "product", label: "Product", format: "text", wrap: true },
            { key: "first_price_paid", label: "First paid", format: "money" },
            { key: "last_price_paid", label: "Last paid", format: "money" },
            { key: "list_price_today", label: "List price", format: "money" },
          ],
          rows: rows.slice(0, limit),
        };
      }
    }
  }
}

// The queries return more columns than a table shows (a customer's city, a
// product's category). Only what is on the screen leaves the server, so the
// notice naming the text other people wrote (text.ts) misses nothing.
function onlyShown(table: View<"table">): View<"table"> {
  return { ...table, rows: table.rows.map((row) => Object.fromEntries(table.columns.map(({ key }) => [key, row[key] ?? null]))) };
}

const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();

// ---- the user's own work ------------------------------------------------------

async function readDraft(ctx: TenantContext): Promise<Draft | "unreachable"> {
  try {
    return await userState(ctx).viewDraft();
  } catch (error) {
    // The rest of the screen is still worth showing.
    console.error({ event: "dashboard.draft_failed", error: errorForLog(error) });
    return "unreachable";
  }
}

function draftTable(draft: Draft | "unreachable" | null): View<"table"> {
  const reached = draft !== null && draft !== "unreachable" ? draft : null;
  return {
    type: "table",
    show: "draft",
    title: "Your draft order",
    note: reached?.customer ? `For ${quoted(reached.customer)}, dated ${reached.orderDate ?? "the day it is submitted"}. Not ordered yet.` : undefined,
    empty: reached ? "No products in your draft." : "Your draft couldn't be read just now. Try again in a moment.",
    columns: [
      { key: "product", label: "Product", format: "text", wrap: true },
      { key: "quantity", label: "Quantity", format: "count" },
    ],
    rows: reached ? reached.items.map(({ product, quantity }) => ({ product, quantity })) : [],
  };
}

async function importReport(db: DbClient, ctx: TenantContext): Promise<View<"report">> {
  const base = { type: "report", show: "import", title: "Your latest import", empty: "You haven't imported any orders yet." } as const;
  const found = await readImport(db, ctx, null, 0);
  if (!found) return base;
  const { status, reason, startedAt, finished, total, done, failed, pending, ordersCreated, summary } = found;
  return {
    ...base,
    note: `Started ${startedAt.slice(0, 16).replace("T", " ")} UTC.`,
    ...(status !== "queued" ? { problem: { title: "The import stopped", reason: oneLine(reason ?? "", 500) } } : {}),
    ...(finished || status !== "queued"
      ? {}
      : { progress: { message: `${done + failed} of ${total} rows processed, ${pending} to go.`, done: { count: done + failed, of: total, label: "Rows processed" } } }),
    figures: [
      { label: "Rows saved", value: done, format: "count" },
      { label: "Rows failed", value: failed, format: "count" },
      { label: "Orders created", value: ordersCreated, format: "count" },
    ],
    tables: [
      {
        title: "Why rows failed",
        empty: "No rows failed.",
        columns: [
          { key: "label", label: "Problem", format: "text", wrap: true },
          { key: "rows", label: "Rows", format: "count" },
        ],
        rows: summary.map(({ label, rows }) => ({ label, rows })),
      },
    ],
  };
}

const LINES = [
  { key: "name", label: "Name", format: "text", wrap: true },
  { key: "orders", label: "Orders", format: "count" },
  { key: "revenue", label: "Revenue", format: "money" },
] as const;

async function salesReport(db: DbClient, ctx: TenantContext): Promise<View<"report">> {
  const base = { type: "report", show: "sales_report", title: "Your latest sales report", empty: "You haven't started any sales reports yet." } as const;
  const row = await readReport(db, ctx, null);
  if (!row) return base;
  const covers = describePeriod({ from: row.from_month, to: row.to_month });
  const summary = summaryOf(row);
  const state = {
    running: "Being built.",
    awaiting_confirmation: "Waiting for you to confirm its size.",
    awaiting_approval: "Built. Waiting for a company admin to approve it.",
    published: "Approved and published.",
    refused: "", expired: "", failed: "", cancelled: "",
  }[row.status];
  const ended = state === "";
  return {
    ...base,
    note: `For ${covers}. ${state}`.trim(),
    ...(ended ? { problem: { title: `The report was ${row.status === "failed" ? "not built" : row.status}`, reason: oneLine(row.status_reason ?? "", 500) } } : {}),
    ...(row.status === "running" ? { progress: { message: oneLine(row.current_step ?? "Starting", 200) } } : {}),
    ...(summary
      ? {
          figures: [
            { label: "Revenue", value: summary.revenue, format: "money" as const },
            { label: "Orders", value: summary.orders, format: "count" as const },
            ...(summary.best_month ? [{ label: "Best month", value: summary.best_month.name, format: "month" as const }] : []),
          ],
          tables: [
            { title: "Top products", empty: NO_SALES, columns: [...LINES], rows: summary.top_products.map(({ name, orders, revenue }) => ({ name, orders, revenue })) },
            { title: "Top customers", empty: NO_SALES, columns: [...LINES], rows: summary.top_customers.map(({ name, orders, revenue }) => ({ name, orders, revenue })) },
          ],
        }
      : {}),
  };
}
