import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { type CreatedOrder, MAX_LINES, MAX_NAME_LENGTH, MAX_QUANTITY } from "../sales/create-order";
import { databaseErrorResult, textTable } from "../sales/format";
import { MAX_DAYS_BACK, placeOrder } from "../sales/place-order";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import { createOrderOutput } from "../widgets/contracts";
import { needs } from "../auth/scopes";
import { markUntrusted, plainTextField, quoted } from "../security/untrusted";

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

// Step 11: the checks and the save moved to placeOrder (src/sales/place-order.ts),
// so submit_draft runs exactly the same logic. This tool keeps its input
// schema and how it reports the result.

const isoDate = z.iso.date(); // YYYY-MM-DD, a real calendar day
// Step 16: a name may not carry hidden characters (src/security/untrusted.ts).
const name = plainTextField(z.string().trim().min(1).max(MAX_NAME_LENGTH));

export function registerCreateOrder(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "create_order",
    {
      // Step 16: the token must carry sales:write (src/auth/scopes.ts).
      scopeChallenge: needs.write,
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
        "in the order themselves, or details are missing, use open_order_form to show them a form instead. " +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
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
      // Step 11: every write tool starts with the user's rate limit, so a
      // refused call has changed nothing.
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;

      try {
        const result = await placeOrder(ctx, { customer, orderDate: order_date, items });
        return result.ok ? createdResult(result.order) : problemResult(result.message);
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}

// The names come from the company's records, which people outside the user's
// control may have written (a customer's own name, an imported product), so
// they are quoted on one line and the result is marked (step 16, R1).
export const ORDER_UNTRUSTED_FIELDS = ["customer name", "city", "product names"] as const;

export function createdResult(order: CreatedOrder): CallToolResult {
  const table = textTable(order.lines.map((line) => ({ ...line })));
  const text =
    `Created order ${order.order_no} for ${quoted(order.customer.name)} (${quoted(order.customer.city)}), dated ${order.order_date}. ` +
    `Amounts in Rs:\n\n${table}\n\nTotal: Rs ${order.total}.`;
  return markUntrusted({ content: [{ type: "text", text }], structuredContent: { ...order } }, ORDER_UNTRUSTED_FIELDS);
}

// A recoverable error: the model can read it, fix the request and try again.
// Nothing was saved.
export function problemResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: `${message} Nothing was saved.` }] };
}
