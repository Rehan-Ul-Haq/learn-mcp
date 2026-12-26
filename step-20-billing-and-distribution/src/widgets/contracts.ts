import { z } from "zod";
import { describeWidget } from "./catalog";

// The shapes of the results the widgets show, in one place.
//
// The tools use these as their outputSchema (so the SDK checks every result
// against them), and the widgets parse each result with the same schema
// before drawing it. If a tool's result changes shape, the widget says so
// clearly instead of drawing nonsense.
//
// This file must stay safe to bundle into a browser page: it imports zod and
// the widget catalogue, nothing else. No database, no Worker types, no secrets.

// list_orders
export const orderRow = z.object({
  order_no: z.string(),
  order_date: z.string(),
  customer: z.string(),
  city: z.string(),
  lines: z.number(),
  units: z.number(),
  total: z.number(),
});
export const listOrdersOutput = z.object({
  orders: z.array(orderRow).describe("This page of orders, newest first. Dates are YYYY-MM-DD; totals are rupees."),
  next_cursor: z
    .string()
    .nullable()
    .describe("Pass this back as cursor for the next page; null when this is the last page."),
});
export type OrderRow = z.infer<typeof orderRow>;
export type ListOrdersOutput = z.infer<typeof listOrdersOutput>;

// get_sales_summary
export const SUMMARY_GROUPS = ["month", "product", "customer"] as const;
export type SummaryGroup = (typeof SUMMARY_GROUPS)[number];
export const salesTotals = z.object({
  orders: z.number(),
  revenue: z.number(),
  average_order_value: z.number().nullable(),
  largest_order: z.number().nullable(),
});
export const salesSummaryOutput = z.object({
  group_by: z.enum(SUMMARY_GROUPS),
  period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
  totals: salesTotals.describe("The whole period, every group included."),
  rows: z
    .array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])))
    .describe("One object per group, with revenue_share_pct: its share of the period's revenue."),
  truncated: z.boolean().describe("True when more groups exist than were returned; totals still include them."),
});
export type SalesSummaryOutput = z.infer<typeof salesSummaryOutput>;

// create_order
export const orderLine = z.object({ product: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() });
export const createOrderOutput = z.object({
  order_no: z.string().describe("The new order's number, for invoices and later look-ups."),
  order_date: z.string(),
  customer: z.object({ name: z.string(), city: z.string() }),
  lines: z.array(orderLine).describe("Each line at the price charged (today's list price), in rupees."),
  total: z.number().describe("The order total in rupees."),
});
export type CreateOrderOutput = z.infer<typeof createOrderOutput>;

// open_order_form
export const formCustomer = z.object({ name: z.string(), email: z.string(), city: z.string() });
export const formProduct = z.object({ name: z.string(), category: z.string(), list_price: z.number() });
export const orderFormOutput = z.object({
  customers: z.array(formCustomer).describe("The company's customers, by name. The form offers only these."),
  products: z.array(formProduct).describe("The company's products, by name, with today's list price in rupees."),
  prefill: z
    .object({
      customer: z.string().nullable(),
      items: z.array(z.object({ product: z.string(), quantity: z.number() })),
    })
    .describe("What the form starts with, from the request. The user can change all of it before saving."),
  truncated: z
    .object({ customers: z.boolean(), products: z.boolean() })
    .describe("True when the company has more than the form can list."),
});
export type FormCustomer = z.infer<typeof formCustomer>;
export type FormProduct = z.infer<typeof formProduct>;
export type OrderFormOutput = z.infer<typeof orderFormOutput>;

// generate_sales_report and get_report_status (step 14): the TaskStatus widget.
// The widget is shown with generate_sales_report. It gets one of three
// results, and follows a running report with get_report_status (through the
// host) until it is built:
//   reportStartedOutput   the report has started (the task handle, or the
//                         plain answer for clients without Tasks)
//   reportConfirmOutput   a report longer than 12 months, waiting for the
//                         user to confirm it in the chat (clients without Tasks)
//   reportDoneOutput      the task's result: the saved report itself
export const reportLine = z.object({ name: z.string(), orders: z.number(), units: z.number(), revenue: z.number() });
export const savedReport = z.object({
  period: z.object({ from: z.string(), to: z.string() }),
  orders: z.number(),
  units: z.number(),
  revenue: z.number(),
  months: z.array(reportLine),
  products: z.array(reportLine),
  customers: z.array(reportLine),
});
export const reportStartedOutput = z.object({
  report_id: z.string(),
  from_month: z.string(),
  to_month: z.string(),
  status: z.literal("running"),
});
export const reportConfirmOutput = z.object({ needs_confirmation: z.literal(true), months: z.number(), orders: z.number() });
export const reportDoneOutput = z.object({ report_id: z.string(), report: savedReport });
// The part of get_report_status's result the widget reads.
export const reportStatusView = z.object({
  report_id: z.string(),
  from_month: z.string(),
  to_month: z.string(),
  status: z.string(),
  status_reason: z.string().nullable(),
  current_step: z.string().nullable(),
  run_error: z.string().nullable(),
  summary: z
    .object({
      orders: z.number(),
      units: z.number(),
      revenue: z.number(),
      best_month: reportLine.nullable(),
      top_products: z.array(reportLine),
      top_customers: z.array(reportLine),
    })
    .nullable(),
});
export type ReportLine = z.infer<typeof reportLine>;
export type SavedReport = z.infer<typeof savedReport>;
export type ReportStatusView = z.infer<typeof reportStatusView>;

// show_dashboard (step 19): one screen made of approved parts. The model sends
// which parts and which period (dashboardPart, PERIOD_NAMES); the server sends
// back what to draw (dashboardOutput), every figure filled in. The kinds are
// the widget library's (catalog.ts). A form is never a part: it changes data,
// and this screen only shows it.
export const PERIOD_NAMES = [
  "this_month", "last_month", "next_month", "this_quarter", "last_quarter", "next_quarter", "this_year", "last_year", "custom",
] as const;
export type PeriodName = (typeof PERIOD_NAMES)[number];

export const CHART_SHOWS = ["trend", "product", "customer", "category", "city", "forecast"] as const;
export const TABLE_SHOWS = ["orders", "slow_products", "lapsed_customers", "repeat_customers", "price_changes", "draft"] as const;
export const REPORT_SHOWS = ["import", "sales_report"] as const;
export const MAX_PARTS = 5;
export const MAX_PART_ROWS = 10;

const partLimit = z.number().int().min(1).max(MAX_PART_ROWS).optional();
export const dashboardPart = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("kpi") }).describe(describeWidget("kpi")),
  z
    .strictObject({
      type: z.literal("chart"),
      show: z
        .enum(CHART_SHOWS)
        .describe(
          "trend: revenue by month, with earlier months for comparison. product, customer, category, city: the period's " +
            "revenue ranked by it. forecast: a simple projection for the period beside what was really sold.",
        ),
      limit: partLimit.describe(`For the rankings: how many bars, 1 to ${MAX_PART_ROWS}. Defaults to 5.`),
    })
    .describe(describeWidget("chart")),
  z
    .strictObject({
      type: z.literal("table"),
      show: z
        .enum(TABLE_SHOWS)
        .describe(
          "orders: the period's latest orders. slow_products: what sells least, including what never sold. " +
            "lapsed_customers: customers who stopped ordering. repeat_customers: one-time against repeat customers. " +
            "price_changes: products whose price changed. draft: the user's own unsaved draft order.",
        ),
      limit: partLimit.describe(`How many rows, 1 to ${MAX_PART_ROWS}. Defaults to 5.`),
    })
    .describe(describeWidget("table")),
  z
    .strictObject({
      type: z.literal("report"),
      show: z
        .enum(REPORT_SHOWS)
        .describe("import: the user's latest bulk import of orders. sales_report: the user's latest sales report."),
    })
    .describe(describeWidget("report")),
]);
export type DashboardPart = z.infer<typeof dashboardPart>;

// How a value is written on the screen (widgets/shared/format.ts).
export const FORMATS = ["text", "money", "count", "percent", "month"] as const;
const cell = z.union([z.string(), z.number(), z.null()]);
const figure = z.object({ label: z.string(), value: cell, format: z.enum(FORMATS), detail: z.string().optional() });
const column = z.object({ key: z.string(), label: z.string(), format: z.enum(FORMATS), wrap: z.boolean().optional() });
const tableContent = {
  title: z.string(),
  note: z.string().optional(),
  empty: z.string(),
  columns: z.array(column),
  rows: z.array(z.record(z.string(), cell)),
};
const chartPoint = z.object({
  label: z.string().describe("A name, or a month as YYYY-MM."),
  value: z.number().nullable().describe("Revenue in rupees; null for a month that hasn't started."),
  share: z.number().optional().describe("Percent of the period's revenue."),
  context: z.boolean().optional().describe("True for a month outside the period, shown for comparison."),
  projected: z.number().optional().describe("The projection for this month, in rupees."),
});
export type Figure = z.infer<typeof figure>;
export type ChartPoint = z.infer<typeof chartPoint>;

export const dashboardView = z.discriminatedUnion("type", [
  z.object({ type: z.literal("kpi"), title: z.string(), note: z.string().optional(), empty: z.string(), figures: z.array(figure) }),
  z.object({
    type: z.literal("chart"),
    show: z.enum(CHART_SHOWS),
    title: z.string(),
    note: z.string().optional(),
    empty: z.string(),
    points: z.array(chartPoint),
  }),
  z.object({ type: z.literal("table"), show: z.enum(TABLE_SHOWS), ...tableContent }),
  z.object({
    type: z.literal("report"),
    show: z.enum(REPORT_SHOWS),
    title: z.string(),
    note: z.string().optional(),
    empty: z.string(),
    progress: z.object({ message: z.string(), done: z.object({ count: z.number(), of: z.number(), label: z.string() }).optional() }).optional(),
    problem: z.object({ title: z.string(), reason: z.string() }).optional(),
    figures: z.array(figure).optional(),
    tables: z.array(z.object(tableContent)).optional(),
  }),
]);
export type DashboardView = z.infer<typeof dashboardView>;

const dashboardFrame = {
  title: z.string(),
  period: z
    .object({ name: z.enum(PERIOD_NAMES), from: z.string(), to: z.string() })
    .nullable()
    .describe("The exact days, both included. Null when no part shows sales."),
};
export const dashboardOutput = z.object({ ...dashboardFrame, parts: z.array(dashboardView) });
export type DashboardOutput = z.infer<typeof dashboardOutput>;
// The screen checks each part on its own, so one it doesn't know (a newer
// server's, say) is named as such and the others are still drawn.
export const dashboardScreen = z.object({ ...dashboardFrame, parts: z.array(z.unknown()) });

// get_my_plan (step 20): the company's plan and what it has used this month.
// plans_url is a web page: the screen links to it and never holds a checkout.
export const planOutput = z.object({
  plan: z.string().describe("The plan's name: Free, Pro or Team."),
  price_usd: z.number().describe("US dollars a month."),
  month: z.string().describe("The month counted, YYYY-MM."),
  resets_on: z.string().describe("The day the counts start again, YYYY-MM-DD."),
  usage: z.array(
    z.object({
      what: z.string(),
      used: z.number(),
      limit: z.number(),
      left: z.number(),
    }),
  ),
  notice: z.string().nullable().describe("Something the user should know: a plan that ends, or a payment that failed."),
  can_change: z.boolean().describe("True if this user is a company admin, who may change the plan."),
  plans_url: z.string().describe("The web page where an admin changes the plan. It opens in the browser."),
});
export type PlanOutput = z.infer<typeof planOutput>;
