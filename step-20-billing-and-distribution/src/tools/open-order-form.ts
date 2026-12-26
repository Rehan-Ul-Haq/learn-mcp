import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { FORM_CUSTOMERS_SQL, FORM_PRODUCTS_SQL, MAX_FORM_CHOICES } from "../sales/catalog";
import { MAX_LINES, MAX_NAME_LENGTH, MAX_QUANTITY } from "../sales/create-order";
import { databaseErrorResult } from "../sales/format";
import { RESULT_BUDGET, resultSize } from "../widgets/budget";
import { type FormCustomer, type FormProduct, type OrderFormOutput, orderFormOutput } from "../widgets/contracts";
import { ORDER_FORM_URI } from "../widgets/uris";
import { appToolScope, needs } from "../auth/scopes";
import { markUntrusted, quoted, untrustedNotice } from "../security/untrusted";

// Opens the order form: a screen where the user picks the customer, products
// and quantities, checks the total and presses Save.
//
// This tool only READS. It sends the form the company's customers and
// products to choose from, and anything the user already said, as a
// starting point. Nothing is saved until the user presses Save; the form then
// calls create_order through the host, as the signed-in user, and
// create_order checks the company and every name again, as it does for the
// model. So the form can't do anything the user couldn't already ask for.

const name = z.string().trim().min(1).max(MAX_NAME_LENGTH);

// How much of each list goes into the text answer. The form shows the whole
// list; the model only needs enough to help when there is no form.
const TEXT_LIST = 30;

// Step 16: the lists are the company's customers and products, text other
// people wrote, so the result is marked as data (src/security/untrusted.ts).
const OUTSIDER_FIELDS = ["customer names", "customer emails", "cities", "product names"];

export function registerOpenOrderForm(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "open_order_form",
    {
      // Step 16: the token must carry sales:read (src/auth/scopes.ts).
      ...appToolScope(needs.read),
      title: "Open the order form",
      description:
        "Show a form where the user enters a new sales order for their company themselves: they choose the " +
        "customer and products from the company's own lists, set quantities, see the total in Pakistani rupees " +
        "(Rs) and press Save. Use this when the user wants to enter, place, record, book or draft a new order or " +
        "sale, especially when they haven't given every detail or want to check it before it is saved. Pass anything they already said (the customer, products and " +
        "quantities) and the form starts filled in; they can change it all. Calling this saves nothing: the " +
        "order is created only when the user presses Save. If no form appears, use create_order instead, after " +
        "confirming the details with the user.",
      inputSchema: z.strictObject({
        customer: name
          .optional()
          .describe("The customer the user named, if any: their name or email as they said it. The form picks the match."),
        items: z
          .array(
            z.strictObject({
              product: name.describe("The product as the user named it."),
              quantity: z
                .number()
                .int()
                .min(1)
                .max(MAX_QUANTITY)
                .describe(`How many units, a whole number from 1 to ${MAX_QUANTITY}.`),
            }),
          )
          .max(MAX_LINES)
          .optional()
          .describe(`Products and quantities the user already named, up to ${MAX_LINES}. Omit if none.`),
      }),
      outputSchema: orderFormOutput,
      // It reads the company's lists and changes nothing, so calling it twice is harmless.
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: ORDER_FORM_URI } },
    },
    async ({ customer, items }) => {
      try {
        const { customers, products } = await forTenant(ctx, async (db) => ({
          customers: (await db.query<FormCustomer>(FORM_CUSTOMERS_SQL, [ctx.orgId, MAX_FORM_CHOICES + 1])).rows,
          products: (await db.query<FormProduct>(FORM_PRODUCTS_SQL, [ctx.orgId, MAX_FORM_CHOICES + 1])).rows,
        }));

        const form = fitToBudget({
          customers: customers.slice(0, MAX_FORM_CHOICES),
          products: products.slice(0, MAX_FORM_CHOICES),
          prefill: { customer: customer ?? null, items: items ?? [] },
          truncated: { customers: customers.length > MAX_FORM_CHOICES, products: products.length > MAX_FORM_CHOICES },
        });
        const listed = form.customers.length > 0 && form.products.length > 0;
        return markUntrusted({ content: [{ type: "text", text: summaryText(form) }], structuredContent: form }, listed ? OUTSIDER_FIELDS : []);
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}

// Keeps the whole result (text and lists) under the hosts' size cap
// (src/widgets/budget.ts). Real catalogs are far smaller; this is for a
// company whose 200 customers and 200 products all have very long names.
// It drops the last tenth of the longer list until the result fits, and marks
// that list truncated, so the form can say only the first ones are listed.
export function fitToBudget(form: OrderFormOutput): OrderFormOutput {
  let fitted = form;
  // (Stops when both lists are empty too, so it always ends.)
  // The notice markUntrusted puts in front of the text counts too.
  const notice = `${untrustedNotice(OUTSIDER_FIELDS)}\n`;
  while (resultSize(notice + summaryText(fitted), fitted) > RESULT_BUDGET && fitted.customers.length + fitted.products.length > 0) {
    const list = JSON.stringify(fitted.customers).length >= JSON.stringify(fitted.products).length ? "customers" : "products";
    const kept = Math.floor(fitted[list].length * 0.9);
    fitted = { ...fitted, [list]: fitted[list].slice(0, kept), truncated: { ...fitted.truncated, [list]: true } };
  }
  return fitted;
}

// What the model reads, and all a client without the form shows: what the
// form offers, what it starts with, and what to do if there is no form.
export function summaryText(form: OrderFormOutput): string {
  const { customers, products, prefill } = form;
  if (customers.length === 0 || products.length === 0) {
    return (
      "Opened the order form, but your company has no " +
      (customers.length === 0 ? "customers" : "products") +
      " yet, so no order can be entered. Customers and products come from your sales data; they can't be added here."
    );
  }
  const list = (values: string[]) =>
    values.slice(0, TEXT_LIST).join("; ") + (values.length > TEXT_LIST ? `; and ${values.length - TEXT_LIST} more` : "");
  const start = [
    prefill.customer ? `customer ${quoted(prefill.customer)}` : "",
    ...prefill.items.map((item) => `${item.quantity} × ${quoted(item.product)}`),
  ].filter(Boolean);
  return (
    `Opened the order form for ${customers.length} customers and ${products.length} products` +
    (start.length > 0 ? `, starting with ${start.join(", ")}` : "") +
    ". The user chooses and changes everything in the form, and the order is saved only when they press Save; " +
    "nothing has been saved yet.\n\n" +
    // Each name, email and city as one quoted line: data, never a new line of instructions.
    `Customers: ${list(customers.map((c) => `${quoted(c.name)} (${quoted(c.email)}, ${quoted(c.city)})`))}.\n` +
    `Products, list price in Rs: ${list(products.map((p) => `${quoted(p.name)} (Rs ${p.list_price})`))}.\n\n` +
    "If this app doesn't show the form, confirm the customer, products and quantities with the user and call create_order."
  );
}
