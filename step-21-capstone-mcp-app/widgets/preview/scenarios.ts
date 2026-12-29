import type { DashboardOutput, DashboardPart, DashboardView, OrderOutput, ReorderFormOutput, StockRow } from "../../src/widgets/contracts";

// Made-up results for the preview host, typed with the tools' own contracts, so
// a change to a tool that its screen doesn't expect fails the type check here.

export type WidgetName = "stock-table" | "reorder-form" | "order-card" | "dashboard";
interface Result {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}
export interface Scenario {
  label: string;
  widget: WidgetName;
  input: Record<string, unknown>;
  result: Result;
  // What the fake server does with the screen's own calls.
  calls?: "refuse" | "vanish";
}

const ok = (data: object, text = "the tool's text answer"): Result => ({ content: [{ type: "text", text }], structuredContent: data as Record<string, unknown> });
const failed = (text: string): Result => ({ isError: true, content: [{ type: "text", text }] });

// A name holding page code: a screen must show it as text, and nothing may run.
const HOSTILE = '<img src=x onerror="alert(1)">Bad Name Traders';

// ---- Stock -----------------------------------------------------------------

const row = (code: string, name: string, unit: string, on_hand: number, on_order: number, reorder_point: number, target: number, supplier: string | null, unit_cost: number | null): StockRow => ({
  code, name, category: "Fasteners", unit, on_hand, on_order, reorder_point, target_level: target,
  state: on_hand <= 0 ? "out" : on_hand <= reorder_point ? "low" : "ok",
  supplier, unit_cost,
  suggested_quantity: on_hand + on_order <= reorder_point ? target - on_hand - on_order : 0,
});
const STOCK = [
  row("ANC-M10", "Anchor bolt M10", "piece", 86, 0, 50, 200, "Karachi Fasteners Co", 45),
  row("HNG-075", "Door hinge 75 mm", "piece", 52, 60, 40, 150, "Lahore Steel Traders", 85),
  row("NAL-050", "Wire nail 50 mm", "kg", 0, 100, 30, 100, "Karachi Fasteners Co", 290),
  row("SCR-440", "Wood screw 4 x 40 mm", "box", 24, 0, 25, 80, "Karachi Fasteners Co", 320),
  row("TPM-005", "Measuring tape 5 m, with a long name that has to wrap on a phone", "piece", 9, 0, 10, 36, HOSTILE, 420),
  row("ZZZ-NEW", "Drill 600 W", "piece", 0, 0, 0, 0, null, null),
];
function stock({ show = "all", search = "", cursor }: Record<string, unknown>) {
  const words = String(search).toLowerCase();
  const rows = STOCK.filter((r) => (show === "all" || (show === "low" ? r.state !== "ok" : r.state === "out")) && `${r.code} ${r.name}`.toLowerCase().includes(words));
  const start = cursor === "page-2" ? 4 : 0;
  return {
    products: rows.slice(start, start + 4),
    next_cursor: rows.length > start + 4 ? "page-2" : null,
    counts: { products: STOCK.length, low: STOCK.filter((r) => r.state === "low").length, out: STOCK.filter((r) => r.state === "out").length },
    currency: "PKR",
  };
}

// ---- Orders ----------------------------------------------------------------

const order = (changes: Partial<OrderOutput> = {}): OrderOutput => ({
  order_no: "PO-261227-7KQ2M",
  status: "awaiting_approval",
  late: false,
  supplier: { name: "Lahore Steel Traders", email: "orders@lahoresteel.example", phone: "042-5550101", payment_terms: "30 days", lead_time_days: 5 },
  lines: [
    { code: "HNG-075", name: "Door hinge 75 mm", unit: "piece", supplier_code: "LST-H75", quantity: 100, unit_cost: 85, line_total: 8500, received: 0 },
    { code: "LCK-MRT", name: "Mortise lock set", unit: "set", supplier_code: null, quantity: 20, unit_cost: 2450.5, line_total: 49010, received: 0 },
  ],
  currency: "PKR",
  total: 57510,
  notes: "For the Canal Road site.",
  raised_by: "Sana",
  raised_on: "2026-12-24",
  approval: null, approved_by: null, approved_on: null, sent_by: null, sent_on: null, expected_on: null, received_on: null,
  cancelled_by: null, cancelled_on: null, cancel_reason: null,
  reminders: [
    { on: "2026-12-25", about: "waiting 1 day(s) for approval", result: "emailed 2 manager(s)" },
    { on: "2026-12-27", about: "waiting 3 day(s) for approval", result: "the email couldn't be sent" },
  ],
  next_step: "A manager has to approve it; it has waited 4 day(s).",
  own_approval: false,
  supplier_message: null,
  ...changes,
});
const MESSAGE = "Purchase order PO-261227-7KQ2M from Indus Hardware\nTo: Lahore Steel Traders\n\nPlease supply:\n- 100 piece: Door hinge 75 mm (your code LST-H75, our code HNG-075) at PKR 85.00 each\n\nTotal: PKR 57,510.00";
const APPROVED: Partial<OrderOutput> = {
  status: "approved", approval: "manager", approved_by: "Musa", approved_on: "2026-12-26", supplier_message: MESSAGE,
  next_step: "Send it to the supplier (its text is below), then mark it as sent.",
};
const SENT: Partial<OrderOutput> = {
  ...APPROVED, status: "sent", sent_by: "Sana", sent_on: "2026-12-28", expected_on: "2027-01-02", next_step: "Wait for the delivery, due on 2027-01-02, then book it in.",
};
const LATE: Partial<OrderOutput> = {
  ...SENT, late: true, expected_on: "2026-12-20", supplier: { ...order().supplier, name: HOSTILE },
  lines: order().lines.map((line, i) => ({ ...line, received: i === 0 ? 40 : 0 })),
  next_step: "Ask the supplier where it is: it was due on 2026-12-20, 8 day(s) ago.",
};

// ---- Reorder form ----------------------------------------------------------

const SUPPLIERS = [
  { name: "Karachi Fasteners Co", to_reorder: 1, estimated_cost: 17_920 },
  { name: HOSTILE, to_reorder: 1, estimated_cost: 11_340 },
  { name: "Lahore Steel Traders", to_reorder: 0, estimated_cost: 0 },
];
function form(input: Record<string, unknown>): ReorderFormOutput {
  const supplier = typeof input.supplier === "string" ? input.supplier : SUPPLIERS[0].name;
  const products = STOCK.filter((r) => r.supplier === supplier).map(({ category: _c, supplier: _s, target_level: _t, unit_cost, ...r }) => ({ ...r, unit_cost: unit_cost!, min_order: 10 }));
  return {
    suppliers: SUPPLIERS,
    supplier,
    lead_time_days: 3,
    products,
    lines: products.filter((p) => p.suggested_quantity > 0).map((p) => ({ code: p.code, quantity: p.suggested_quantity })),
    unmatched: [],
    more_products: false,
    currency: "PKR",
    approved_at_once_up_to: 50_000,
  };
}
function raised(input: Record<string, unknown>): OrderOutput {
  const items = input.items as { product: string; quantity: number }[];
  const lines = items.map(({ product, quantity }) => {
    const p = STOCK.find((r) => r.code === product)!;
    return { code: p.code, name: p.name, unit: p.unit, supplier_code: null, quantity, unit_cost: p.unit_cost!, line_total: p.unit_cost! * quantity, received: 0 };
  });
  const total = lines.reduce((sum, line) => sum + line.line_total, 0);
  return order({ ...(total <= 50_000 ? { ...APPROVED, approval: "within_limit", approved_by: null } : {}), supplier: { ...order().supplier, name: String(input.supplier) }, lines, total, notes: (input.notes as string) ?? null });
}

// ---- Dashboard -------------------------------------------------------------

const VIEWS: Record<DashboardPart, DashboardView> = {
  overview: {
    type: "kpi", part: "overview", title: "The stockroom today", empty: "Your company has no products yet.",
    note: "Stock value is on hand × what the preferred supplier charges today. It is an estimate, not an accounting figure.",
    figures: [
      { label: "Stock value (estimate)", value: 284_311, format: "money" },
      { label: "Running low", value: 5, format: "count", detail: "of 18 products" },
      { label: "Out of stock", value: 1, format: "count" },
      { label: "Waiting for approval", value: 1, format: "count", detail: "worth PKR 159,900.00" },
      { label: "Late deliveries", value: 1, format: "count", detail: "oldest was due 2026-12-20" },
    ],
  },
  running_low: {
    type: "table", part: "running_low", title: "Running low", note: "Most urgent first.", empty: "Nothing is running low.",
    columns: [{ key: "code", label: "Code", format: "text" }, { key: "name", label: "Product", format: "text", wrap: true }, { key: "on_hand", label: "On hand", format: "count" }, { key: "suggested_quantity", label: "Order now", format: "count" }],
    rows: STOCK.filter((r) => r.state !== "ok").map(({ code, name, on_hand, suggested_quantity }) => ({ code, name, on_hand, suggested_quantity: suggested_quantity || null })),
  },
  stock_value: {
    type: "chart", part: "stock_value", title: "Stock value by category", empty: "Nothing in stock has a price yet.", format: "money", labels: { point: "Category", value: "Value" },
    points: [{ label: "Door fittings", value: 73_080, share: 60.5 }, { label: "Fasteners", value: 47_700, share: 39.5 }],
  },
  waiting_approval: {
    type: "table", part: "waiting_approval", title: "Waiting for a manager's approval", empty: "No order is waiting for approval.",
    columns: [{ key: "order_no", label: "Order", format: "text" }, { key: "supplier", label: "Supplier", format: "text", wrap: true }, { key: "since", label: "Days waiting", format: "count" }, { key: "total", label: "Total", format: "money" }, { key: "reminded", label: "Last reminder", format: "text" }],
    rows: [{ order_no: "PO-261222-DEM03", supplier: HOSTILE, since: 5, total: 159_900, reminded: "2026-12-25 (no email)" }],
  },
  late_deliveries: { type: "table", part: "late_deliveries", title: "Late deliveries", empty: "No delivery is late.", columns: [{ key: "order_no", label: "Order", format: "text" }], rows: [] },
  most_used: {
    type: "chart", part: "most_used", title: "Most used products", empty: "Nothing was sold or used.", format: "count", labels: { point: "Product", value: "Units out" },
    points: [{ label: "Anchor bolt M10 (piece)", value: 64 }, { label: "Door hinge 75 mm (piece)", value: 54 }, { label: "Insulation tape, black (roll)", value: 48 }],
  },
};
function dashboard(input: Record<string, unknown>): DashboardOutput {
  const days = typeof input.days === "number" ? input.days : 30;
  const parts = (input.parts as DashboardPart[]).map((part) => (part === "most_used" ? { ...VIEWS[part], note: `Units sold or used in the last ${days} days.` } : VIEWS[part]));
  return { as_of: "2026-12-28", days, currency: "PKR", parts };
}

// ---- The scenarios ---------------------------------------------------------

const all = { parts: ["overview", "running_low", "waiting_approval", "late_deliveries", "stock_value", "most_used"] };
const card = (label: string, changes: Partial<OrderOutput>, calls?: Scenario["calls"]): Scenario => ({ label: `Order card: ${label}`, widget: "order-card", input: {}, result: ok(order(changes)), calls });

export const SCENARIOS: Scenario[] = [
  { label: "Stock table: everything", widget: "stock-table", input: {}, result: ok(stock({})) },
  { label: "Stock table: low, calls fail", widget: "stock-table", input: { show: "low" }, result: ok(stock({ show: "low" })), calls: "refuse" },
  { label: "Stock table: no products", widget: "stock-table", input: {}, result: ok({ products: [], next_cursor: null, counts: { products: 0, low: 0, out: 0 }, currency: "PKR" }) },
  { label: "Reorder form: what is low", widget: "reorder-form", input: {}, result: ok(form({})) },
  { label: "Reorder form: opened for one product, another is low too", widget: "reorder-form", input: {}, result: ok({ ...form({}), lines: [{ code: "ANC-M10", quantity: 10 }] }) },
  { label: "Reorder form: something not found, nothing low", widget: "reorder-form", input: {}, result: ok({ ...form({ supplier: "Lahore Steel Traders" }), unmatched: ["hinges"] }) },
  { label: "Reorder form: the server refuses", widget: "reorder-form", input: {}, result: ok(form({})), calls: "refuse" },
  { label: "Reorder form: no answer to Save", widget: "reorder-form", input: {}, result: ok(form({})), calls: "vanish" },
  { label: "Reorder form: no supplier has prices", widget: "reorder-form", input: {}, result: ok({ ...form({}), suppliers: [], supplier: null, products: [], lines: [] }) },
  card("waiting", {}),
  card("approved, to send", APPROVED),
  card("late, partly here", LATE),
  card("received", { ...SENT, status: "received", received_on: "2026-12-30", supplier_message: null, next_step: "Nothing: everything has arrived." }),
  card("cancelled", { status: "cancelled", cancelled_by: "Musa", cancelled_on: "2026-12-27", cancel_reason: "Ordered twice", next_step: "Nothing: it was cancelled." }),
  { label: "Order card: waiting for a confirmation", widget: "order-card", input: {}, result: failed("Confirmation needed, nothing has changed yet. ... \"confirmation\": \"SECRET-TOKEN\"") },
  { label: "Order card: no such order", widget: "order-card", input: {}, result: failed("Your company has no purchase order PO-261227-AAAAA. Use list_purchase_orders to find it.") },
  { label: "Dashboard: every part", widget: "dashboard", input: all, result: ok(dashboard(all)) },
  { label: "Dashboard: a part it doesn't know", widget: "dashboard", input: { parts: ["stock_value"] }, result: ok({ ...dashboard({ parts: ["stock_value"] }), parts: [{ type: "map" }, VIEWS.stock_value] }) },
];

// What the screens' own calls get back. null: no answer at all.
export function answer(scenario: Scenario, name: string, args: Record<string, unknown>): Result | null {
  if (scenario.calls === "vanish") return null;
  if (scenario.calls === "refuse") return failed("Karachi Fasteners Co sells at least 100 of SCR-440 at a time. Raise the quantity.\nNothing was changed.");
  switch (name) {
    case "list_stock":
      return ok(stock(args));
    case "open_reorder_form":
      return ok(form(args));
    case "create_purchase_order":
      return ok(raised(args));
    case "mark_purchase_order_sent":
      return ok(order(SENT));
    case "get_purchase_order":
      return ok(scenario.result.structuredContent as object);
    case "show_inventory_dashboard":
      return ok(dashboard(args));
    default:
      return failed(`The preview has no answer for ${name}.`);
  }
}
