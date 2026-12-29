import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { appToolScope, needs } from "../auth/scopes";
import { forTenant } from "../db/tenant";
import { reorderForm } from "../inventory/reorder";
import { MAX_ITEMS, MAX_UNITS } from "../inventory/shared";
import { databaseErrorResult, money, textTable } from "../results";
import { markUntrusted, quoted } from "../security/untrusted";
import type { TenantContext } from "../tenant/context";
import { RESULT_BUDGET, resultSize } from "../widgets/budget";
import { leftOut, type ReorderFormOutput, reorderFormOutput } from "../widgets/contracts";
import { REORDER_FORM_URI } from "../widgets/uris";
import { fields } from "./fields";

const UNTRUSTED = ["supplier names", "product names"];
const TEXT_ROWS = 30; // the form has them all; the text needs only enough to go on without it

export function registerOpenReorderForm(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "open_reorder_form",
    {
      ...appToolScope(needs.read),
      title: "Open the reorder form",
      description:
        "Show a form for ordering from a supplier. It starts with the products that need reordering and how many to order, at that " +
        "supplier's prices and minimums; the user changes what they like and presses Save. Use this whenever the user wants to " +
        "reorder, restock, order more or raise a purchase order: 'let's reorder', 'order hinges from Lahore Steel', 'we need more " +
        "paint'. For the weekly review, or advice on what to buy and why, start with get_reorder_review. Pass only what they said. With no supplier it opens the one with the most to reorder, and the user can " +
        "switch. Opening it saves nothing, so there is no need to ask first. Use list_stock instead when they only want to see what " +
        "is low, and get_purchase_order for an order that exists already. Only if this app shows no form, agree the details in the " +
        "chat and use create_purchase_order.",
      inputSchema: z.strictObject({
        supplier: fields.supplier.optional().describe("The supplier the user named, as they said it. Leave out if they named none."),
        items: z
          .array(
            z.strictObject({
              product: fields.product.describe("A product the user named: its code, or its name or part of it."),
              quantity: z.number().int().min(1).max(MAX_UNITS).optional().describe("How many, only if the user said."),
            }),
          )
          .max(MAX_ITEMS)
          .optional()
          .describe(
            "Products the user named in this request. Leave out to start with everything that needs reordering, also when a product " +
              "only came up earlier in the chat: 'make an order for Lahore Steel' names none.",
          ),
      }),
      outputSchema: reorderFormOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: REORDER_FORM_URI } },
    },
    async ({ supplier, items }): Promise<CallToolResult> => {
      try {
        const form = fitToBudget(await forTenant(ctx, (db) => reorderForm(db, ctx.orgId, { supplier, items })));
        return markUntrusted({ content: [{ type: "text", text: formText(form) }], structuredContent: form }, form.suppliers.length > 0 ? UNTRUSTED : []);
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}

// Very long names can still make a full list too big for a host
// (src/widgets/budget.ts). Products from the end go first: those that need
// ordering are at the start.
export function fitToBudget(form: ReorderFormOutput): ReorderFormOutput {
  let fitted = form;
  while (resultSize(formText(fitted), fitted) + 500 > RESULT_BUDGET && fitted.products.length > 0) {
    const products = fitted.products.slice(0, Math.floor(fitted.products.length * 0.9));
    const kept = new Set(products.map((p) => p.code));
    fitted = { ...fitted, products, lines: fitted.lines.filter((line) => kept.has(line.code)), more_products: true };
  }
  return fitted;
}

// What the model reads, and all that an app without screens shows.
export function formText(form: ReorderFormOutput): string {
  const { suppliers, supplier, products, lines, unmatched, currency } = form;
  if (suppliers.length === 0) {
    return "The reorder form has nothing to order yet: no supplier has a price list. A manager can add prices with save_product or import_list.";
  }
  const toReorder = suppliers.filter((s) => s.to_reorder > 0);
  const others = toReorder.filter((s) => s.name !== supplier);
  const missing = unmatched.length > 0 && `Not found, or more than one fits, so ask the user: ${unmatched.map((said) => quoted(said)).join(", ")}.`;
  if (supplier === null) {
    return [
      toReorder.length === 0 ? "Opened the reorder form. Nothing needs reordering now." : "Opened the reorder form, with no supplier chosen yet.",
      missing,
      `Suppliers: ${suppliers.slice(0, TEXT_ROWS).map((s) => quoted(s.name)).join(", ")}.`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  const rows = lines.map(({ code, quantity }) => {
    const p = products.find((product) => product.code === code)!;
    return { code, name: p.name, "on hand": p.on_hand, "on order": p.on_order, order: quantity, "at least": p.min_order, cost: money(currency, p.unit_cost * quantity) };
  });
  const more = leftOut(products, lines);
  const total = lines.reduce((sum, { code, quantity }) => sum + products.find((p) => p.code === code)!.unit_cost * quantity, 0);
  return [
    `Opened the reorder form for ${quoted(supplier)}. Nothing is saved until the user presses Save.`,
    rows.length === 0
      ? more.length > 0 ? "It starts empty." : "It is empty: nothing from this supplier needs reordering now."
      : `It starts with:\n\n${textTable(rows.slice(0, TEXT_ROWS))}${rows.length > TEXT_ROWS ? `\n\nand ${rows.length - TEXT_ROWS} more` : ""}\n\nEstimated total ${money(currency, total)}.`,
    missing,
    more.length > 0 &&
      `Not in this order, but also to reorder from ${quoted(supplier)}: ${more.slice(0, TEXT_ROWS).map((p) => `${p.suggested_quantity} of ${p.code} ${quoted(p.name)}`).join(", ")}. Tell the user.`,
    others.length > 0 && `Also to reorder: ${others.slice(0, TEXT_ROWS).map((s) => `${s.to_reorder} product(s) from ${quoted(s.name)}`).join(", ")}.`,
    form.approved_at_once_up_to > 0
      ? `An order up to ${money(currency, form.approved_at_once_up_to)} needs no manager; a larger one waits for approval.`
      : "This order will wait for a manager's approval.",
    "If this app shows no form, agree the details with the user, then call create_purchase_order.",
  ]
    .filter(Boolean)
    .join("\n\n");
}
