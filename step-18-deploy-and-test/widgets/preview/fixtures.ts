import type {
  CreateOrderOutput,
  ListOrdersOutput,
  OrderFormOutput,
  ReportStatusView,
  SalesSummaryOutput,
  SavedReport,
} from "../../src/widgets/contracts";

// Sample tool results for the preview host. Made up, in the shape the real
// tools return (src/widgets/contracts.ts checks that at type level), so each
// widget can be tried in every state without a server, a database or a chat.

type Result = {
  isError?: boolean;
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
};

const ok = (text: string, structuredContent: object): Result => ({
  content: [{ type: "text", text }],
  structuredContent: structuredContent as Record<string, unknown>,
});
export const toolError = (text: string): Result => ({ isError: true, content: [{ type: "text", text }] });

// A customer name holding page code: the table must show it as text, and nothing may run.
const HOSTILE = '<img src=x onerror="alert(1)">Bad Name Traders';

export const ORDERS_PAGE_1: ListOrdersOutput = {
  orders: [
    { order_no: "IT-26-0110", order_date: "2026-08-29", customer: "Khan Brothers General Store", city: "Peshawar", lines: 1, units: 12, total: 15000 },
    { order_no: "IT-26-0109", order_date: "2026-08-23", customer: "Lahore Tikka House", city: "Lahore", lines: 1, units: 10, total: 31000 },
    { order_no: "IT-26-0108", order_date: "2026-08-21", customer: HOSTILE, city: "Sialkot", lines: 2, units: 12, total: 21580 },
    { order_no: "IT-26-0107", order_date: "2026-08-18", customer: "Multan Sweets & Bakers", city: "Multan", lines: 2, units: 32, total: 8780 },
  ],
  next_cursor: "page-2",
};
export const ORDERS_PAGE_2: ListOrdersOutput = {
  orders: [
    { order_no: "IT-26-0106", order_date: "2026-08-11", customer: "Faisal Super Mart", city: "Faisalabad", lines: 1, units: 6, total: 17700 },
    { order_no: "IT-26-0105", order_date: "2026-08-07", customer: "Khan Brothers General Store", city: "Peshawar", lines: 1, units: 5, total: 3000 },
  ],
  next_cursor: null,
};

const TOTALS = { orders: 110, revenue: 1_284_350, average_order_value: 11_675.91, largest_order: 62_000 };
const PERIOD = { from: "2026-01-01", to: "2026-08-31" };
export const SUMMARIES: Record<string, SalesSummaryOutput> = {
  month: {
    group_by: "month",
    period: PERIOD,
    totals: TOTALS,
    rows: ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08"].map((month, i) => {
      const revenue = [98_000, 121_500, 143_200, 152_000, 171_300, 166_850, 219_000, 212_500][i];
      return { month, orders: 10 + i, units: 120 + i * 9, revenue, revenue_share_pct: Math.round((1000 * revenue) / TOTALS.revenue) / 10 };
    }),
    truncated: false,
  },
  product: {
    group_by: "product",
    period: PERIOD,
    totals: TOTALS,
    rows: [
      ["Canola Oil 5L", "Cooking Oil", 248_000],
      ["Sunflower Oil 5L", "Cooking Oil", 201_250],
      ["Sella Rice 5kg", "Rice & Grains", 176_400],
      ["Chakki Atta 10kg", "Rice & Grains", 140_000],
      ["Black Tea 950g", "Tea & Beverages", 98_450],
    ].map(([product, category, revenue]) => ({
      product,
      category,
      units: 50,
      orders: 20,
      revenue,
      revenue_share_pct: Math.round((1000 * Number(revenue)) / TOTALS.revenue) / 10,
    })),
    truncated: true,
  },
  customer: {
    group_by: "customer",
    period: PERIOD,
    totals: TOTALS,
    rows: [
      ["Khan Brothers General Store", "Peshawar", 301_000],
      ["Madina Cash & Carry", "Karachi", 254_300],
      [HOSTILE, "Sialkot", 120_000],
    ].map(([customer, city, revenue]) => ({
      customer,
      city,
      orders: 14,
      revenue,
      last_order: "2026-08-29",
      revenue_share_pct: Math.round((1000 * Number(revenue)) / TOTALS.revenue) / 10,
    })),
    truncated: false,
  },
};

export const ORDER_FORM: OrderFormOutput = {
  customers: [
    { name: "Faisal Super Mart", email: "faisal.mart@mail.example", city: "Faisalabad" },
    { name: "Khan Brothers General Store", email: "khanbros@mail.example", city: "Peshawar" },
    { name: "Madina Cash & Carry", email: "purchase@madinacc.example", city: "Karachi" },
  ],
  products: [
    { name: "Black Tea 950g", category: "Tea & Beverages", list_price: 1790 },
    { name: "Canola Oil 5L", category: "Cooking Oil", list_price: 3100 },
    { name: "Sella Rice 5kg", category: "Rice & Grains", list_price: 2100 },
  ],
  // As if the user said "10 sella rice and 2 basmati for Madina": basmati isn't in the list.
  prefill: { customer: "madina cash & carry", items: [{ product: "sella rice 5kg", quantity: 10 }, { product: "Basmati 5kg", quantity: 2 }] },
  truncated: { customers: false, products: false },
};

export function createdOrder(args: Record<string, unknown>): CreateOrderOutput {
  const items = (args.items as { product: string; quantity: number }[]) ?? [];
  const lines = items.map((item) => {
    const price = ORDER_FORM.products.find((p) => p.name === item.product)?.list_price ?? 0;
    return { product: item.product, quantity: item.quantity, unit_price: price, line_total: price * item.quantity };
  });
  const customer = ORDER_FORM.customers.find((c) => c.email === args.customer) ?? ORDER_FORM.customers[0];
  return {
    order_no: "IT-26-0111",
    order_date: typeof args.order_date === "string" ? args.order_date : new Date().toISOString().slice(0, 10),
    customer: { name: customer.name, city: customer.city },
    lines,
    total: lines.reduce((sum, line) => sum + line.line_total, 0),
  };
}

// ---- step 14: the TaskStatus widget ------------------------------------------

export const REPORT_ID = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";

const line = (name: string, orders: number, revenue: number) => ({ name, orders, units: orders * 3, revenue });
const MONTHS = Array.from({ length: 18 }, (_, i) => {
  const month = new Date(Date.UTC(2025, 6 + i, 1)).toISOString().slice(0, 7);
  return line(month, 180 + ((i * 37) % 90), 410_000 + ((i * 53_000) % 250_000));
});

export const SAVED_REPORT: SavedReport = {
  period: { from: "2025-07", to: "2026-12" },
  orders: MONTHS.reduce((n, m) => n + m.orders, 0),
  units: MONTHS.reduce((n, m) => n + m.units, 0),
  revenue: MONTHS.reduce((n, m) => n + m.revenue, 0),
  months: MONTHS,
  products: [line("Basmati Rice 5kg", 1200, 2_400_000), line("Cooking Oil 1L", 900, 1_100_000), line(HOSTILE, 300, 250_000)],
  customers: [line("Indus Mart", 800, 1_900_000), line("Chenab Traders", 640, 1_300_000)],
};

// What get_report_status answers on the preview's Nth call: a few pages of
// progress, then built and waiting for approval with its summary.
export function reportStatus(call: number): ReportStatusView {
  const base = { report_id: REPORT_ID, from_month: "2025-07", to_month: "2026-12", status_reason: null, run_error: null };
  if (call < 4) return { ...base, status: "running", current_step: `reading orders: page ${call + 1} of 4`, summary: null };
  return {
    ...base,
    status: "awaiting_approval",
    current_step: "waiting for an admin to approve it",
    summary: {
      orders: SAVED_REPORT.orders,
      units: SAVED_REPORT.units,
      revenue: SAVED_REPORT.revenue,
      best_month: MONTHS[5],
      top_products: SAVED_REPORT.products,
      top_customers: SAVED_REPORT.customers,
    },
  };
}

// Each scenario: which widget, what the model "called" it with, and its result.
export interface Scenario {
  widget: "orders-table" | "sales-chart" | "order-form" | "task-status";
  label: string;
  input: Record<string, unknown>;
  result: Result;
  // How the fake server answers the widget's own tool calls.
  failCalls?: boolean;
}

export const SCENARIOS: Scenario[] = [
  { widget: "orders-table", label: "Orders: two pages (Next, Previous), hostile name", input: { from: "2026-08-01", limit: 4 }, result: ok("4 orders", ORDERS_PAGE_1) },
  { widget: "orders-table", label: "Orders: the model paged ahead", input: { cursor: "page-2" }, result: ok("The last orders", ORDERS_PAGE_2) },
  { widget: "orders-table", label: "Orders: none match", input: { customer: "nobody" }, result: ok("No orders match", { orders: [], next_cursor: null }) },
  { widget: "orders-table", label: "Orders: tool error", input: { from: "2026-09-01", to: "2026-08-01" }, result: toolError("The date range is backwards: from (2026-09-01) is after to (2026-08-01).") },
  { widget: "orders-table", label: "Orders: Next page fails", input: {}, result: ok("4 orders", ORDERS_PAGE_1), failCalls: true },
  { widget: "sales-chart", label: "Chart: by month (regroup buttons work)", input: { group_by: "month" }, result: ok("summary", SUMMARIES.month) },
  { widget: "sales-chart", label: "Chart: top products, truncated", input: { group_by: "product", limit: 5 }, result: ok("summary", SUMMARIES.product) },
  { widget: "sales-chart", label: "Chart: no sales in the period", input: { group_by: "month" }, result: ok("No sales", { ...SUMMARIES.month, totals: { orders: 0, revenue: 0, average_order_value: null, largest_order: null }, rows: [] }) },
  { widget: "order-form", label: "Form: prefilled, one product not found", input: {}, result: ok("form", ORDER_FORM) },
  { widget: "order-form", label: "Form: Save is refused by the server", input: {}, result: ok("form", { ...ORDER_FORM, prefill: { customer: null, items: [] } }), failCalls: true },
  { widget: "order-form", label: "Form: company has no products", input: {}, result: ok("form", { ...ORDER_FORM, products: [], prefill: { customer: null, items: [] } }) },
  { widget: "task-status", label: "Report: started, then built page by page", input: { from_month: "2025-07", to_month: "2026-12" }, result: ok("started", { report_id: REPORT_ID, from_month: "2025-07", to_month: "2026-12", status: "running" }) },
  { widget: "task-status", label: "Report: the task's finished result", input: { from_month: "2025-07", to_month: "2026-12" }, result: ok("built", { report_id: REPORT_ID, report: SAVED_REPORT }) },
  { widget: "task-status", label: "Report: needs confirmation (no Tasks)", input: { from_month: "2025-07", to_month: "2026-12" }, result: ok("confirm", { needs_confirmation: true, months: 18, orders: 4210 }) },
  { widget: "task-status", label: "Report: tool error", input: { from_month: "2027-01", to_month: "2027-03" }, result: toolError("2027-03 hasn't started yet, so it has no sales. End the report at 2026-12 or earlier. No report was started.") },
];
