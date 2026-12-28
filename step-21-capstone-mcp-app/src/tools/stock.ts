import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { appToolScope, needs } from "../auth/scopes";
import { forTenant } from "../db/tenant";
import { findProduct } from "../inventory/products";
import { decodeCursor, done, encodeCursor, onHand } from "../inventory/shared";
import { applyCounts, listStock, recordMovement, stockCounts } from "../inventory/stock";
import { databaseErrorResult, problemResult, textTable } from "../results";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";
import { markUntrusted, quoted } from "../security/untrusted";
import type { TenantContext } from "../tenant/context";
import { settingsIn } from "../tenant/settings";
import { listStockOutput } from "../widgets/contracts";
import { STOCK_TABLE_URI } from "../widgets/uris";
import { fields, items } from "./fields";
import { MANAGERS_ONLY, refuseUnlessManager } from "./manager-only";

const moved = z.object({
  code: z.string(),
  name: z.string(),
  unit: z.string(),
  change: z.number().int(),
  on_hand: z.number().int().describe("What is left now."),
});

export function registerStock(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "list_stock",
    {
      ...appToolScope(needs.read),
      title: "Stock table",
      description:
        "Show a table of the company's products: how many are on hand and on their way, the reorder point, and how many to order now. " +
        "The user can filter it, search it and page through it. Use it to see or find products: 'what are we low on?' (show: low), " +
        "'what has run out?' (show: out), 'how many hinges do we have?' (search: hinge), or to find a product's code. Use " +
        "open_reorder_form when they want to order, get_product for one product's prices, suppliers and history, and " +
        "show_inventory_dashboard for an overview, stock value or what is used most.",
      inputSchema: z.strictObject({
        show: z.enum(["all", "low", "out"]).default("all").describe("low: at or below the reorder point, including none left. out: none left. Default all."),
        search: fields.search.optional().describe("Part of a code, name or category."),
        supplier: fields.search.optional().describe("Only products whose preferred supplier's name contains this."),
        limit: fields.limit,
        cursor: fields.cursor,
      }),
      outputSchema: listStockOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: STOCK_TABLE_URI } },
    },
    async ({ show, search, supplier, limit, cursor }): Promise<CallToolResult> => {
      const after = decodeCursor(z.object({ code: z.string().max(40) }), cursor);
      if (!after.ok) return problemResult(after.problem);
      try {
        const { page, counts, currency } = await forTenant(ctx, async (db) => ({
          page: await listStock(db, ctx.orgId, { show, search, supplier, after: after.value?.code, limit }),
          counts: await stockCounts(db, ctx.orgId),
          currency: (await settingsIn(db, ctx.orgId)).currency,
        }));
        const next_cursor = page.more ? encodeCursor({ code: page.rows.at(-1)!.code }) : null;
        const summary = `The company has ${counts.products} product(s): ${counts.low} low and ${counts.out} out of stock.`;
        const table = textTable(
          page.rows.map((row) => ({
            code: row.code,
            name: row.name,
            "on hand": `${row.on_hand} ${row.unit}`,
            "on order": row.on_order,
            "reorder at": row.reorder_point,
            state: row.state,
            "order now": row.suggested_quantity || "",
            supplier: row.supplier,
          })),
        );
        const text =
          page.rows.length === 0
            ? `${summary} None match this request.`
            : `${summary} Showing ${page.rows.length}:\n\n${table}${next_cursor ? "\n\nThere are more: pass next_cursor as cursor." : ""}`;
        return markUntrusted(
          { content: [{ type: "text", text }], structuredContent: { products: page.rows, next_cursor, counts, currency } },
          page.rows.length > 0 ? ["product names", "categories", "supplier names"] : [],
        );
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );

  server.registerTool(
    "record_stock_movement",
    {
      scopeChallenge: needs.write,
      title: "Record stock in or out",
      description:
        "Record goods sold, used by the company, or returned by a customer. All the products are saved, or none. It refuses to take " +
        "out more than is on hand. Each call adds a new record, so don't repeat one that worked; if you aren't sure, get_product " +
        "shows the latest movements. For a supplier's delivery use receive_purchase_order; for a wrong count, correct_stock.",
      inputSchema: z.strictObject({
        kind: z.enum(["sold", "used", "returned"]).describe("sold or used takes stock out; returned puts it back."),
        items: items("How many units, always as a positive number."),
        reason: fields.line(300).optional().describe("A short note, if the user gave one."),
      }),
      outputSchema: z.object({ kind: z.string(), items: z.array(moved) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ kind, items: asked, reason }): Promise<CallToolResult> => {
      try {
        const saved = await forTenant(ctx, (db) => recordMovement(db, ctx, { kind, items: asked, reason }), { write: true });
        if (!saved.ok) return problemResult(saved.problem);
        const text = `Recorded as ${kind}:\n\n${textTable(saved.value.map((m) => ({ code: m.code, name: m.name, change: m.change, "on hand now": `${m.on_hand} ${m.unit}` })))}`;
        return markUntrusted({ content: [{ type: "text", text }], structuredContent: { kind, items: saved.value } }, ["product names"]);
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );

  server.registerTool(
    "correct_stock",
    {
      scopeChallenge: needs.admin,
      title: "Correct a stock count",
      description:
        "Set one product's stock to what was counted on the shelf. Give the number counted, not the difference. The correction is " +
        `added to the product's history with its reason; nothing is erased. For many products at once use import_list. ${MANAGERS_ONLY} ${CONFIRMATION_NOTE}`,
      inputSchema: z.strictObject({
        product: fields.product,
        counted: z.number().int().min(0).max(1_000_000).describe("How many are really there."),
        reason: fields.line(300).describe("Why the count was wrong, in the user's words, such as 'three were damaged'. Ask if they didn't say."),
        confirmation: confirmationArgument,
      }),
      outputSchema: moved,
      // It replaces the current count, and doing it twice changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ product: ref, counted, reason, confirmation }, call) => {
      const refused = refuseUnlessManager(ctx, "correct stock");
      if (refused) return refused;
      try {
        const found = await forTenant(ctx, async (db) => {
          const product = await findProduct(db, ctx.orgId, ref);
          return product.ok ? done({ product: product.value, before: (await onHand(db, ctx.orgId, [product.value.id])).get(product.value.id)! }) : product;
        });
        if (!found.ok) return problemResult(found.problem);
        const { product, before } = found.value;
        const answer = (change: number): CallToolResult =>
          markUntrusted(
            {
              content: [
                {
                  type: "text",
                  text:
                    change === 0
                      ? `${product.code} already has ${counted} ${quoted(product.unit)} on hand, so there was nothing to correct.`
                      : `${product.code} ${quoted(product.name)} now has ${counted} on hand (${change > 0 ? "+" : ""}${change}).`,
                },
              ],
              structuredContent: { code: product.code, name: product.name, unit: product.unit, change, on_hand: counted },
            },
            ["product names"],
          );
        if (before === counted) return answer(0);

        const confirmed = await confirmAction(
          ctx,
          {
            tool: "correct_stock",
            // The stock the person was shown is part of what they confirm. If a
            // sale changes it before they answer, they are asked again.
            args: { product: product.code, counted, reason, before },
            action: `Correct the stock of ${product.code} ${quoted(product.name)} from ${before} to ${counted}. Reason: ${quoted(reason, 300)}.`,
            typeThis: product.code,
          },
          call,
          confirmation,
        );
        if (!confirmed.confirmed) return confirmed.result;
        const changes = await forTenant(ctx, (db) => applyCounts(db, ctx, [{ id: product.id, counted }], reason), { write: true });
        return answer(changes.get(product.id)!);
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}
