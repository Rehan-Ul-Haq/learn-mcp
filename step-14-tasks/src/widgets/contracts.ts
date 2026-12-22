import { z } from "zod";

// The shapes of the results the widgets show, in one place.
//
// The tools use these as their outputSchema (so the SDK checks every result
// against them), and the widgets parse each result with the same schema
// before drawing it. If a tool's result changes shape, the widget says so
// clearly instead of drawing nonsense.
//
// This file must stay safe to bundle into a browser page: it imports zod and
// nothing else. No database, no Worker types, no secrets.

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
