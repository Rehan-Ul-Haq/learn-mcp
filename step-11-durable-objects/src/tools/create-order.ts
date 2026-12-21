import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { DatabaseError } from "../db/client";
import { forTenant } from "../db/tenant";
import {
  type CreatedOrder,
  insertOrder,
  MAX_LINES,
  MAX_NAME_LENGTH,
  MAX_QUANTITY,
  newOrderNo,
  type OrderProblem,
} from "../sales/create-order";
import { databaseErrorResult, textTable } from "../sales/format";
import { createOrderOutput } from "../widgets/contracts";

// Records a new order for the caller's company: one customer, one or more
// products with quantities. The order and all its lines are saved in one
// transaction, so a failure never leaves an order without its lines.
//
// The input is strict: names and whole-number quantities only, within the
// database's own limits, and nothing else (no price, no order number, no
// company). Anything the model can fix (an unknown product, a date in the
// future) comes back as a clear error naming what to change, and nothing is
// saved.
//
// Step 9: the order form widget (open_order_form) calls this same tool when
// the user presses Save. The call comes through the host, as the signed-in
// user, so it gets exactly the checks below: nothing is trusted because it
// came from our own screen.

// Orders are dated in Pakistan time, where Stockroom's customers trade, so
// "today" doesn't flip a day early or late around midnight UTC. (Per-company
// settings, such as a time zone, come with per-company config in later steps.)
const TIME_ZONE = "Asia/Karachi";
// How far back an order may be dated: enough to record last month's paper
// orders, not so far that a typo in the year slips through.
const MAX_DAYS_BACK = 90;
// How many times to pick a new order number if one is already taken.
const ORDER_NO_ATTEMPTS = 3;

const isoDate = z.iso.date(); // YYYY-MM-DD, a real calendar day
const name = z.string().trim().min(1).max(MAX_NAME_LENGTH);

export function registerCreateOrder(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new sales order for the user's company: one existing customer and the products they bought, with " +
        "quantities. Each line is charged at the product's current list price, in Pakistani rupees (Rs); the price " +
        "can't be set here. The order is saved with all its lines, or not at all, and gets a new order number. " +
        "Name the customer by their exact email or exact name, and each product by its exact name (capitals don't " +
        "matter); if you aren't sure of a product's exact name, find it with find_products, and a customer's with " +
        "list_orders filtered by customer. Confirm the " +
        "customer, products and quantities with the user before calling: each call creates a new order. " +
        "Customers and products must already exist; this tool can't create them. If the user would rather fill " +
        "in the order themselves, or details are missing, use open_order_form to show them a form instead.",
      inputSchema: z.strictObject({
        customer: name.describe("The customer's exact email or exact name, as stored (not case-sensitive)."),
        order_date: isoDate
          .optional()
          .describe(`The order's date, as YYYY-MM-DD. Omit for today. Not in the future, and at most ${MAX_DAYS_BACK} days ago.`),
        items: z
          .array(
            z.strictObject({
              product: name.describe("The product's exact name (not case-sensitive)."),
              quantity: z
                .number()
                .int()
                .min(1)
                .max(MAX_QUANTITY)
                .describe(`How many units, a whole number from 1 to ${MAX_QUANTITY}.`),
            }),
          )
          .min(1)
          .max(MAX_LINES)
          .describe(`The products ordered, 1 to ${MAX_LINES} lines, each product once.`),
      }),
      outputSchema: createOrderOutput,
      // It adds an order and changes nothing that exists, so it isn't
      // destructive. It isn't idempotent: calling it twice creates two orders.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer, order_date, items }) => {
      // Checks the schema can't express: the date window and repeated products.
      const today = todayIn(TIME_ZONE);
      const orderDate = order_date ?? today;
      if (orderDate > today) {
        return problem(`The order date ${orderDate} is in the future (today is ${today}). Use today or an earlier date.`);
      }
      const earliest = addDays(today, -MAX_DAYS_BACK);
      if (orderDate < earliest) {
        return problem(
          `The order date ${orderDate} is more than ${MAX_DAYS_BACK} days ago (the earliest allowed is ${earliest}). Check the year.`,
        );
      }
      const repeated = repeatedProducts(items.map((item) => item.product));
      if (repeated.length > 0) {
        return problem(
          `Each product can appear only once; ${quoteList(repeated)} is listed more than once. Add the quantities together into one line.`,
        );
      }

      const input = { customer, orderDate, items };
      for (let attempt = 1; ; attempt++) {
        try {
          const result = await forTenant(ctx, (db) => insertOrder(db, ctx.orgId, newOrderNo(orderDate), input), {
            write: true,
          });
          if (!result.ok) return problem(describeProblem(result.problem));
          return created(result.order);
        } catch (error) {
          // 23505: unique_violation. With names and lines checked above, the
          // only unique rule left to break is (org_id, order_no): the random
          // number was taken. Nothing was saved, so try a new number.
          if (error instanceof DatabaseError && error.code === "23505" && attempt < ORDER_NO_ATTEMPTS) continue;
          return databaseErrorResult(error);
        }
      }
    },
  );
}

function created(order: CreatedOrder): CallToolResult {
  const table = textTable(order.lines.map((line) => ({ ...line })));
  const text =
    `Created order ${order.order_no} for ${order.customer.name} (${order.customer.city}), dated ${order.order_date}. ` +
    `Amounts in Rs:\n\n${table}\n\nTotal: Rs ${order.total}.`;
  return { content: [{ type: "text", text }], structuredContent: { ...order } };
}

// A recoverable error: the model can read it, fix the request and try again.
// Nothing was saved.
function problem(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: `${message} Nothing was saved.` }] };
}

function describeProblem(problem: OrderProblem): string {
  switch (problem.kind) {
    case "unknown_customer":
      return (
        `Your company has no customer with the email or name "${problem.customer}". ` +
        "Check the spelling, or find the customer with list_orders. New customers can't be added here."
      );
    case "ambiguous_customer":
      return `More than one of your customers is called "${problem.customer}". Use the customer's email instead.`;
    case "unknown_products":
      return (
        `Your company has no product named ${quoteList(problem.products)}. ` +
        "Use exact product names, for example from get_sales_summary grouped by product."
      );
    case "ambiguous_products":
      return `More than one product matches ${quoteList(problem.products)} when capitals are ignored. Use the exact capitals.`;
  }
}

// "Today" as YYYY-MM-DD in a time zone. en-CA formats dates as YYYY-MM-DD.
function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function addDays(isoDay: string, days: number): string {
  const date = new Date(`${isoDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Products named more than once, ignoring capitals (as the look-up does).
function repeatedProducts(products: string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const product of products) {
    const key = product.toLowerCase();
    if (seen.has(key)) repeated.add(product);
    seen.add(key);
  }
  return [...repeated];
}

function quoteList(values: string[]): string {
  return values.map((v) => `"${v}"`).join(", ");
}
