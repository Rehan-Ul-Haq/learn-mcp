// From an event to what the model can do next: a report task or a widget.
//
// An event on its own only says what happened. Every event this server sends
// (by poll, by webhook, and from list_recent_events) also carries, in its
// _meta, the exact tool calls that follow from it, with their arguments
// filled in from the event:
//
//   order.created            -> list_orders for that day     (the OrdersTable widget)
//   sales.threshold_reached  -> generate_sales_report for that month
//                               (a task where the client supports Tasks, with
//                               the TaskStatus widget; a report ID otherwise)
//                            -> get_sales_summary by product for that month
//                               (the SalesChart widget)
//
// The model reads them the way it reads a tool description: a suggestion, not
// an order. Three rules keep that so:
//   - ask_user_first: true on anything that starts work (a report). Getting an
//     event is not permission to act; the user says yes first, and the tool
//     then checks the caller's rights as it always does.
//   - Arguments are built only from IDs, dates and months, never from text
//     people typed (the customer name stays out), so an event can't smuggle an
//     instruction into a tool call.
//   - Every suggested call is one the tool accepts: test/events.test.ts makes
//     each one through a real MCP client, so a renamed argument fails a test
//     instead of misleading the model.
//
// The widgets come with the tools: each tool's _meta.ui.resourceUri already
// tells an MCP Apps host which screen to show (src/widgets/uris.ts). `widget`
// here only tells the model what the user will see.

import { ORDERS_TABLE_URI, SALES_CHART_URI, TASK_STATUS_URI } from "../widgets/uris";
import type { EventName, EventPayloads, OrderCreated, SalesThresholdReached } from "./definitions";

// Our own _meta key (reverse-DNS prefix, as MCP asks for keys that aren't the spec's).
export const NEXT_STEPS_META_KEY = "com.stockroom/nextSteps";

export interface NextStep {
  tool: string;
  arguments: Record<string, unknown>;
  why: string; // for the model, in a sentence
  ask_user_first: boolean;
  widget?: string; // the screen the tool shows, if any
}

export function nextSteps<N extends EventName>(name: N, data: EventPayloads[N]): NextStep[] {
  return name === "order.created" ? afterOrder(data as OrderCreated) : afterTarget(data as SalesThresholdReached);
}

function afterOrder(order: OrderCreated): NextStep[] {
  return [
    {
      tool: "list_orders",
      // That day's orders: the new one is among them. By date, not by
      // customer name, which is text people typed.
      arguments: { from: order.order_date, to: order.order_date },
      why: `Show order ${order.order_no} among the day's orders, if the user wants to see it.`,
      ask_user_first: false,
      widget: ORDERS_TABLE_URI,
    },
  ];
}

function afterTarget(reached: SalesThresholdReached): NextStep[] {
  const first = `${reached.month}-01`;
  return [
    {
      tool: "generate_sales_report",
      arguments: { from_month: reached.month, to_month: reached.month },
      why: `The month ${reached.month} reached its target: offer to build its sales report. It starts work, so ask the user first.`,
      ask_user_first: true,
      widget: TASK_STATUS_URI,
    },
    {
      tool: "get_sales_summary",
      arguments: { group_by: "product", from: first, to: lastDayOf(reached.month) },
      why: `Show what sold in ${reached.month} in the sales chart.`,
      ask_user_first: false,
      widget: SALES_CHART_URI,
    },
  ];
}

// "2026-02" -> "2026-02-28". Day 0 of the next month is this month's last day.
function lastDayOf(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
}
