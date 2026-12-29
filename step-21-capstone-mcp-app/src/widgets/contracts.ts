// What the tools send to the screens. The server and the widgets both import
// this file, so a tool can't send a shape its screen doesn't expect. It imports
// nothing from the server: the widgets run in the user's browser.

import { z } from "zod";

// How a value is written on the screen (widgets/shared/format.ts).
export const FORMATS = ["text", "money", "count", "percent", "month"] as const;

// ---- Stock -----------------------------------------------------------------

export const stockRow = z.object({
  code: z.string(),
  name: z.string(),
  category: z.string().nullable(),
  unit: z.string(),
  on_hand: z.number().int(),
  on_order: z.number().int().describe("Still to come on open purchase orders."),
  reorder_point: z.number().int(),
  target_level: z.number().int(),
  state: z.enum(["ok", "low", "out"]),
  supplier: z.string().nullable().describe("The preferred supplier."),
  unit_cost: z.number().nullable().describe("What the preferred supplier charges for one."),
  suggested_quantity: z.number().int().describe("How many to order now; 0 if none."),
});
export type StockRow = z.infer<typeof stockRow>;

export const listStockOutput = z.object({
  products: z.array(stockRow),
  next_cursor: z.string().nullable(),
  counts: z.object({ products: z.number().int(), low: z.number().int(), out: z.number().int() }).describe("For the whole company, whatever the filter."),
  currency: z.string(),
});

// ---- Purchase orders -------------------------------------------------------

export const ORDER_STATUSES = ["awaiting_approval", "approved", "sent", "received", "cancelled"] as const;
const day = z.string().nullable().describe("YYYY-MM-DD");

export const orderRow = z.object({
  order_no: z.string(),
  supplier: z.string(),
  status: z.enum(ORDER_STATUSES),
  raised_on: z.string(),
  raised_by: z.string(),
  expected_on: day,
  late: z.boolean(),
  days_waiting: z.number().int().nullable().describe("Days it has waited for approval; null if it isn't waiting."),
  lines: z.number().int(),
  units_ordered: z.number().int(),
  units_received: z.number().int(),
  total: z.number(),
});
export type OrderRow = z.infer<typeof orderRow>;
export const listOrdersOutput = z.object({ orders: z.array(orderRow), next_cursor: z.string().nullable(), currency: z.string() });

export const purchaseOrder = z.object({
  order_no: z.string(),
  status: z.enum(ORDER_STATUSES),
  late: z.boolean(),
  supplier: z.object({
    name: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    payment_terms: z.string().nullable(),
    lead_time_days: z.number().int(),
  }),
  lines: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      unit: z.string(),
      supplier_code: z.string().nullable(),
      quantity: z.number().int(),
      unit_cost: z.number(),
      line_total: z.number(),
      received: z.number().int(),
    }),
  ),
  currency: z.string(),
  total: z.number(),
  notes: z.string().nullable(),
  raised_by: z.string(),
  raised_on: z.string(),
  approval: z.enum(["within_limit", "manager"]).nullable().describe("within_limit: small enough to need nobody."),
  approved_by: z.string().nullable(),
  approved_on: day,
  sent_by: z.string().nullable(),
  sent_on: day,
  expected_on: day,
  received_on: day,
  cancelled_by: z.string().nullable(),
  cancelled_on: day,
  cancel_reason: z.string().nullable(),
  reminders: z
    .array(
      z.object({
        on: z.string().describe("YYYY-MM-DD"),
        about: z.string().describe("What it was about, such as 'waiting 3 days for approval'."),
        result: z.string().describe("What came of it, such as 'emailed 2 manager(s)'."),
      }),
    )
    .describe("Reminders to the managers, oldest first, and whether each was emailed."),
  next_step: z.string(),
});
export type PurchaseOrder = z.infer<typeof purchaseOrder>;

// The order as a tool answers it: with the text to send, while it can be sent.
export const orderOutput = purchaseOrder.extend({
  own_approval: z.boolean().describe("True if the manager who approved it also raised it."),
  supplier_message: z.string().nullable(),
});
export type OrderOutput = z.infer<typeof orderOutput>;

// ---- Reorder form ----------------------------------------------------------

// The limits the form checks as the user types. create_purchase_order has the
// same ones (test/widgets.test.ts compares them).
export const MAX_ORDER_LINES = 50;
export const MAX_ORDER_UNITS = 100_000;

export const reorderProduct = z.object({
  code: z.string(),
  name: z.string(),
  unit: z.string(),
  on_hand: z.number().int(),
  on_order: z.number().int(),
  reorder_point: z.number().int(),
  state: z.enum(["ok", "low", "out"]),
  unit_cost: z.number().describe("What this supplier charges for one."),
  min_order: z.number().int().describe("The fewest this supplier sells at a time."),
  suggested_quantity: z.number().int().describe("0 if it needs none now, or is normally bought from another supplier."),
});
export type ReorderProduct = z.infer<typeof reorderProduct>;

export const reorderFormOutput = z.object({
  suppliers: z
    .array(z.object({ name: z.string(), to_reorder: z.number().int().describe("How many products to order from them now."), estimated_cost: z.number() }))
    .describe("Every supplier with a price list."),
  supplier: z.string().nullable().describe("The supplier the form is open for."),
  lead_time_days: z.number().int().nullable(),
  products: z.array(reorderProduct).describe("What that supplier sells."),
  lines: z.array(z.object({ code: z.string(), quantity: z.number().int() })).describe("What the form starts with."),
  unmatched: z.array(z.string()).describe("What the user named that the form couldn't find."),
  more_products: z.boolean().describe("True if the supplier sells more than are listed."),
  currency: z.string(),
  approved_at_once_up_to: z.number().describe("An order up to this total needs no manager. 0: every order waits."),
});
export type ReorderFormOutput = z.infer<typeof reorderFormOutput>;

// What this supplier's order leaves out although it needs ordering. The form and
// the text both say so: an app may open the form for one product only.
export const leftOut = (products: ReorderProduct[], lines: { code: string }[]): ReorderProduct[] =>
  products.filter((p) => p.suggested_quantity > 0 && !lines.some((line) => line.code === p.code));

// ---- Dashboard -------------------------------------------------------------
// The model names the parts; the server fills in every title and figure.

export const DASHBOARD_PARTS = ["overview", "running_low", "stock_value", "waiting_approval", "late_deliveries", "most_used"] as const;
export type DashboardPart = (typeof DASHBOARD_PARTS)[number];
export const MIN_DAYS = 7;
export const MAX_DAYS = 90;

const cell = z.union([z.string(), z.number(), z.null()]);
const format = z.enum(FORMATS);
const shared = { part: z.enum(DASHBOARD_PARTS), title: z.string(), note: z.string().optional(), empty: z.string() };

export const dashboardView = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("kpi"),
    ...shared,
    figures: z.array(z.object({ label: z.string(), value: cell, format, detail: z.string().optional() })),
  }),
  z.object({
    type: z.literal("chart"),
    ...shared,
    format,
    labels: z.object({ point: z.string(), value: z.string() }),
    points: z.array(z.object({ label: z.string(), value: z.number(), share: z.number().optional().describe("Percent of the whole.") })),
  }),
  z.object({
    type: z.literal("table"),
    ...shared,
    columns: z.array(z.object({ key: z.string(), label: z.string(), format, wrap: z.boolean().optional() })),
    rows: z.array(z.record(z.string(), cell)),
  }),
]);
export type DashboardView = z.infer<typeof dashboardView>;

const frame = { as_of: z.string().describe("The company's day, YYYY-MM-DD."), days: z.number().int().describe("How far back most_used looks."), currency: z.string() };
export const dashboardOutput = z.object({ ...frame, parts: z.array(dashboardView) });
export type DashboardOutput = z.infer<typeof dashboardOutput>;
// The screen checks each part on its own, so one it doesn't know (from a newer
// server) is named as such and the others are still drawn.
export const dashboardScreen = z.object({ ...frame, parts: z.array(z.unknown()) });
