// Step 11: building an order over several messages.
//
//   add_to_draft   set the customer or date, add products     (a write)
//   view_draft     show what the draft holds                   (a read)
//   remove_from_draft  take products out of the draft          (a write that discards)
//   clear_draft    start again                                 (a write that discards)
//   submit_draft   save the draft as a real order in Neon      (a write)
//
// The draft lives in the signed-in user's UserState Durable Object
// (src/state/user-state.ts), reached only through userState(ctx), which names
// the object from the verified company and user. No tool here takes a company
// or user ID, so a draft can only ever be the caller's own. Each user in each
// company has one draft; the same person in another company has another.
//
// submit_draft saves the order with placeOrder, the same checks and the same
// transaction as create_order, and clears the draft only after Neon has
// committed the order. If anything fails, the draft is kept as it was.
//
// Every write tool here starts with the user's rate limit (checkWriteLimit),
// before anything else, so a refused call changes nothing.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { MAX_LINES, MAX_NAME_LENGTH, MAX_QUANTITY } from "../sales/create-order";
import { databaseErrorResult, textTable } from "../sales/format";
import { MAX_DAYS_BACK, placeOrder } from "../sales/place-order";
import type { Draft } from "../state/draft";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import { userState } from "../state/user-state-client";
import { createOrderOutput } from "../widgets/contracts";
import { createdResult, problemResult } from "./create-order";
import { needs } from "../auth/scopes";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";
import { markUntrusted, plainTextField, quoted } from "../security/untrusted";

// Step 16: a name may not carry hidden characters (src/security/untrusted.ts).
const name = plainTextField(z.string().trim().min(1).max(MAX_NAME_LENGTH));

// What the model sees of a draft. The version and timestamps stay inside the
// object: the model never needs them, and submit_draft reads them itself.
const draftOutput = z.object({
  customer: z.string().nullable().describe("The customer's email or name as given, or null if not set yet."),
  order_date: z.string().nullable().describe("YYYY-MM-DD, or null for today (the day it is submitted)."),
  items: z.array(z.object({ product: z.string(), quantity: z.number() })),
  ready_to_submit: z.boolean().describe("True when the draft has a customer and at least one product."),
});

const submitOutput = createOrderOutput.extend({
  draft_cleared: z
    .boolean()
    .describe("True when the draft was emptied. False if the user changed it while the order was being saved: it then still holds those changes."),
});

export function registerDraftOrder(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "add_to_draft",
    {
      // Step 16: the token must carry sales:write (src/auth/scopes.ts).
      scopeChallenge: needs.write,
      title: "Add to the draft order",
      description:
        "Build an order over several messages: set the customer and, optionally, the order date, and add products " +
        "with quantities to the user's draft. Call it as often as needed; a product already in the draft gets the " +
        "new quantity added to it. The draft is kept between messages and conversations for this user only. " +
        "Call it straight away with the names the user gave: there is no need to look them up or view the draft first. The " +
        "result shows the whole draft, the names are checked against the company's records when it is submitted, and " +
        "nothing is ordered until submit_draft. A draft is for one customer: naming a different one while it has products " +
        "is refused, so orders can't mix. " +
        "To take a product out, or change its quantity, use remove_from_draft and add it again. " +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({
        customer: name.optional().describe("The customer's exact email or exact name. Omit to keep the one already set."),
        order_date: z.iso
          .date()
          .optional()
          .describe(`The order's date, YYYY-MM-DD. Omit for today. Not in the future, at most ${MAX_DAYS_BACK} days ago.`),
        items: z
          .array(
            z.strictObject({
              product: name.describe("The product's exact name (not case-sensitive)."),
              quantity: z.number().int().min(1).max(MAX_QUANTITY).describe(`How many units to add, 1 to ${MAX_QUANTITY}.`),
            }),
          )
          .max(MAX_LINES)
          .default([])
          .describe(`Products to add, each once. A draft holds at most ${MAX_LINES} products.`),
        keep_products: z
          .boolean()
          .optional()
          .describe("Set true only after the user says the products already in the draft are for the new customer name, such as to correct its spelling."),
      }),
      outputSchema: draftOutput,
      // It changes the draft but destroys nothing, and calling it twice adds
      // the quantities twice, so it isn't idempotent. It touches only our own
      // state (openWorld false).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer, order_date, items, keep_products }) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;

      if (customer === undefined && order_date === undefined && items.length === 0) {
        return problemResult("Nothing to add: give a customer, an order date or at least one product.");
      }
      const result = await userState(ctx).addToDraft({ customer, orderDate: order_date, items, keepProducts: keep_products });
      if (!result.ok) return problemResult(result.problem);
      return draftResult(result.draft, "Draft updated.");
    },
  );

  server.registerTool(
    "view_draft",
    {
      // Step 16: the token must carry sales:read (src/auth/scopes.ts).
      scopeChallenge: needs.read,
      title: "View the draft order",
      description:
        "Show the user's draft order: the customer, the date and the products with quantities added so far with " +
        "add_to_draft. Use it before submit_draft to confirm the order with the user. If the user also asks about their " +
        "import or sales report, use show_dashboard instead, which shows them together on one screen.",
      inputSchema: z.strictObject({}),
      outputSchema: draftOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => draftResult(await userState(ctx).viewDraft(), "The draft."),
  );

  server.registerTool(
    "remove_from_draft",
    {
      // Step 16: the token must carry sales:write (src/auth/scopes.ts).
      scopeChallenge: needs.write,
      title: "Remove products from the draft order",
      description:
        "Take one or more products out of the user's draft order, by name (capitals don't matter). The customer, " +
        "the date and the other products stay. To change a quantity, remove the product and add it again with " +
        "add_to_draft. Nothing is ordered and saved orders aren't touched. " +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({
        products: z
          .array(name.describe("A product's name, as shown by view_draft."))
          .min(1)
          .max(MAX_LINES)
          .describe("The products to take out of the draft."),
      }),
      outputSchema: draftOutput,
      // It throws away part of what the user built (destructive), and removing
      // the same product twice leaves the same draft (idempotent; the second
      // call reports that it is no longer there).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ products }) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;

      const result = await userState(ctx).removeFromDraft(products);
      if (!result.ok) return problemResult(result.problem);
      const missing = result.notInDraft.length === 0 ? "" : ` Not in the draft, so not removed: ${result.notInDraft.map((p) => `"${p}"`).join(", ")}.`;
      return draftResult(result.draft, `Removed from the draft.${missing}`);
    },
  );

  server.registerTool(
    "clear_draft",
    {
      // Step 16: the token must carry sales:write (src/auth/scopes.ts).
      scopeChallenge: needs.write,
      title: "Clear the draft order",
      description:
        "Empty the user's draft order: the customer, the date and every product. Nothing is ordered and saved " +
        "orders aren't touched. The draft can't be brought back. " +
        `${CONFIRMATION_NOTE} ` +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({ confirmation: confirmationArgument }),
      outputSchema: draftOutput,
      // It throws away what the user built (destructive), and clearing twice
      // leaves the same empty draft (idempotent).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation }, call) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      // Step 16 (SECURITY.md R2): the draft can't be brought back; the person types CLEAR.
      const confirmed = await confirmAction(
        ctx,
        { tool: "clear_draft", args: {}, action: "Empty your draft order: its customer, date and every product. Saved orders aren't touched.", typeThis: "CLEAR" },
        call,
        confirmation,
      );
      if (!confirmed.confirmed) return confirmed.result;
      return draftResult(await userState(ctx).clearDraft(), "The draft is now empty.");
    },
  );

  server.registerTool(
    "submit_draft",
    {
      // Step 16: the token must carry sales:write (src/auth/scopes.ts).
      scopeChallenge: needs.write,
      title: "Submit the draft as an order",
      description:
        "Save the user's draft as a real sales order for their company, priced at each product's current list " +
        "price in Pakistani rupees (Rs), then empty the draft. Show the draft with view_draft and confirm the " +
        "customer, products and quantities with the user before calling: each successful call creates an order. " +
        "If the customer or a product isn't found, or the date isn't allowed, nothing is saved and the draft is " +
        "kept, so it can be fixed with remove_from_draft and add_to_draft. " +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({}),
      outputSchema: submitOutput,
      // Like create_order: it adds an order and destroys no record. Emptying
      // the draft is the point of submitting, not a loss: its contents become
      // the order. Not idempotent: a second submit of a refilled draft is a
      // second order.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async () => submitDraft(ctx),
  );
}

async function submitDraft(ctx: TenantContext): Promise<CallToolResult> {
  const limited = await checkWriteLimit(ctx);
  if (limited) return limited;

  const state = userState(ctx);
  // Marks a submit as running and returns the draft to save. A second
  // submit_draft at the same moment is turned away here, so one draft can't
  // become two orders.
  const begun = await state.beginSubmit();
  if (!begun.ok) {
    return problemResult(
      `This draft is already being submitted. Wait ${begun.retryAfterSeconds} seconds, then check with view_draft ` +
        "and list_orders before submitting again.",
    );
  }
  const draft = begun.draft;

  if (draft.customer === null || draft.items.length === 0) {
    await state.finishSubmit(draft.version, false);
    const missing = draft.customer === null && draft.items.length === 0 ? "a customer and products" : draft.customer === null ? "a customer" : "any products";
    return problemResult(`The draft doesn't have ${missing} yet. Add them with add_to_draft first.`);
  }

  let placed;
  try {
    placed = await placeOrder(ctx, {
      customer: draft.customer,
      orderDate: draft.orderDate ?? undefined,
      items: draft.items,
    });
  } catch (error) {
    // Neon didn't answer or failed: nothing was saved. Keep the draft.
    await state.finishSubmit(draft.version, false);
    return databaseErrorResult(error);
  }
  if (!placed.ok) {
    await state.finishSubmit(draft.version, false);
    return problemResult(`${placed.message} The draft is kept as it was.`);
  }

  // The order is committed in Neon. Only now is the draft emptied, and only
  // the version that was saved. If clearing fails, say so plainly rather than
  // report an error: the model must not submit again and create the order twice.
  let cleared: boolean;
  try {
    cleared = await state.finishSubmit(draft.version, true);
  } catch {
    cleared = false;
  }
  const saved = createdResult(placed.order);
  const note = cleared
    ? " The draft is now empty."
    : " The draft was NOT emptied (it changed while the order was being saved, or couldn't be reached). " +
      "Show it with view_draft and clear it with clear_draft; don't submit it again unless the user wants a second order.";
  const text = (saved.content[0] as { type: "text"; text: string }).text + note;
  // The text already starts with createdResult's notice; keep its _meta mark too.
  return { content: [{ type: "text", text }], structuredContent: { ...placed.order, draft_cleared: cleared }, _meta: saved._meta };
}

function draftResult(draft: Draft, heading: string): CallToolResult {
  const view = {
    customer: draft.customer,
    order_date: draft.orderDate,
    items: draft.items,
    ready_to_submit: draft.customer !== null && draft.items.length > 0,
  };
  const lines = draft.items.length === 0 ? "No products yet." : textTable(draft.items.map((item) => ({ ...item })));
  // Step 16 (R1): the customer and products may have come from someone else's
  // text, so they are quoted on one line and the result is marked.
  const text =
    `${heading}\n\nCustomer: ${draft.customer === null ? "(not set)" : quoted(draft.customer)}\nDate: ${draft.orderDate ?? "today, when submitted"}\n\n${lines}` +
    (view.ready_to_submit ? "\n\nReady to submit with submit_draft once the user confirms." : "");
  return markUntrusted({ content: [{ type: "text", text }], structuredContent: view }, ["customer", "product names"]);
}
