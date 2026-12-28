import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { memberNames, personIn } from "../auth/members";
import { needs } from "../auth/scopes";
import { forTenant } from "../db/tenant";
import { findProduct, pricesOf, type Price, type Product, productByCode, recentMovements, saveProduct } from "../inventory/products";
import { dayIn, done, MAX_UNITS } from "../inventory/shared";
import { stockOf } from "../inventory/stock";
import { databaseErrorResult, money, problemResult, textTable } from "../results";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";
import { markUntrusted, quoted } from "../security/untrusted";
import type { TenantContext } from "../tenant/context";
import { settingsIn } from "../tenant/settings";
import { stockRow } from "../widgets/contracts";
import { fields } from "./fields";
import { MANAGERS_ONLY, refuseUnlessManager } from "./manager-only";

const productOutput = z.object({
  product: stockRow,
  prices: z.array(
    z.object({
      supplier: z.string(),
      unit_cost: z.number(),
      min_order: z.number().int(),
      supplier_code: z.string().nullable(),
      lead_time_days: z.number().int(),
      preferred: z.boolean(),
    }),
  ),
  recent_movements: z.array(
    z.object({
      on: z.string().describe("YYYY-MM-DD"),
      kind: z.string(),
      change: z.number().int(),
      by: z.string(),
      reason: z.string().nullable(),
      order_no: z.string().nullable(),
    }),
  ),
  currency: z.string(),
});
type ProductOutput = z.infer<typeof productOutput>;

const UNTRUSTED = ["product names", "categories", "supplier names", "movement reasons", "display names"];

export function registerProducts(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "get_product",
    {
      scopeChallenge: needs.read,
      title: "Look at one product",
      description:
        "Show one product: its stock, what each supplier charges and the least they sell at a time, and its last 10 movements with who " +
        "recorded them. Use it for 'who sells us these and for how much?' or 'why did this drop?'. To find a product by part of its " +
        "name, use list_stock.",
      inputSchema: z.strictObject({ product: fields.product }),
      outputSchema: productOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ product }) => {
      try {
        return await show(ctx, product);
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );

  server.registerTool(
    "save_product",
    {
      scopeChallenge: needs.admin,
      title: "Add or change a product",
      description:
        "Add a product, or change one that exists, found by its code. When changing, send only what changes. A new product needs a name " +
        "and a unit, and starts with no stock: use correct_stock for what is on the shelf. Prices are saved per supplier; suppliers you " +
        "leave out keep theirs. A price change doesn't touch orders already raised. For a whole spreadsheet use import_list. " +
        `${MANAGERS_ONLY} Adding is saved at once. Changing an existing product must be confirmed. ${CONFIRMATION_NOTE}`,
      inputSchema: z.strictObject({
        code: fields.productCode,
        name: fields.line(200).optional().describe("What the product is called."),
        category: fields.line(100).nullable().optional().describe("Its category; null removes it."),
        unit: fields.line(20).optional().describe("What one is, such as piece, box or metre."),
        reorder_point: z.number().int().min(0).max(1_000_000).optional().describe("Reorder when this many or fewer are left."),
        target_level: z.number().int().min(0).max(1_000_000).optional().describe("How many to have after a reorder. At least the reorder point."),
        prices: z
          .array(
            z.strictObject({
              supplier: fields.supplier,
              unit_cost: z.number().min(0).max(9_999_999_999).multipleOf(0.01).describe("The price of one, in the company's currency."),
              min_order: z.number().int().min(1).max(MAX_UNITS).optional().describe("The fewest they sell at a time. 1 if left out for a new price."),
              supplier_code: fields.line(60).nullable().optional().describe("The supplier's own code for it."),
            }),
          )
          .min(1)
          .max(10)
          .optional()
          .describe("What suppliers charge. Each supplier must exist already."),
        preferred_supplier: fields.supplier.optional().describe("Whom to buy it from. They need a price."),
        confirmation: confirmationArgument,
      }),
      outputSchema: productOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation, ...input }, call) => {
      const refused = refuseUnlessManager(ctx, "add or change products");
      if (refused) return refused;
      try {
        const now = await forTenant(ctx, async (db) => {
          const product = await productByCode(db, ctx.orgId, input.code);
          return product && { product, prices: await pricesOf(db, ctx.orgId, product.id), currency: (await settingsIn(db, ctx.orgId)).currency };
        });
        if (now !== null) {
          const changes = describeChanges(input, now.product, now.prices, now.currency);
          if (changes.length === 0) return await show(ctx, input.code, `${input.code} is already like that, so nothing was changed.`);
          const confirmed = await confirmAction(
            ctx,
            {
              tool: "save_product",
              args: { ...input, changes }, // the old values shown are confirmed too
              action: `Change ${input.code} ${quoted(now.product.name)}: ${changes.join("; ")}.`,
              typeThis: input.code,
            },
            call,
            confirmation,
          );
          if (!confirmed.confirmed) return confirmed.result;
        }
        const saved = await forTenant(ctx, (db) => saveProduct(db, ctx.orgId, input, now === null ? "add" : "change"), { write: true });
        if (!saved.ok) return problemResult(saved.problem);
        return await show(ctx, input.code, `${saved.value.created ? "Added" : "Changed"} ${input.code}.`);
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}

async function show(ctx: TenantContext, ref: string, headline = ""): Promise<CallToolResult> {
  const read = await forTenant(ctx, async (db) => {
    const found = await findProduct(db, ctx.orgId, ref);
    if (!found.ok) return found;
    const { id } = found.value;
    return done({
      product: await stockOf(db, ctx.orgId, id),
      prices: await pricesOf(db, ctx.orgId, id),
      movements: await recentMovements(db, ctx.orgId, id),
      settings: await settingsIn(db, ctx.orgId),
    });
  });
  if (!read.ok) return problemResult(read.problem);
  const { product, prices, movements, settings } = read.value;
  const names = await memberNames(ctx.orgId, movements.map((m) => m.by));
  const output: ProductOutput = {
    product,
    prices,
    recent_movements: movements.map(({ at, by, ...m }) => ({ ...m, on: dayIn(settings.time_zone, at), by: personIn(names, by) })),
    currency: settings.currency,
  };
  const text = [
    headline,
    `${product.code} ${quoted(product.name)}: ${product.on_hand} ${quoted(product.unit)} on hand, ${product.on_order} on order. ` +
      `Reorder at ${product.reorder_point}, up to ${product.target_level}. ` +
      (product.suggested_quantity > 0 ? `Order ${product.suggested_quantity} now.` : "No reorder needed now."),
    prices.length === 0
      ? "No supplier has a price for it yet."
      : `Prices:\n\n${textTable(
          prices.map((p) => ({ supplier: p.supplier, price: money(settings.currency, p.unit_cost), "at least": p.min_order, "lead time": `${p.lead_time_days} day(s)`, preferred: p.preferred ? "yes" : "" })),
        )}`,
    movements.length === 0
      ? "No stock movements yet."
      : `Latest movements:\n\n${textTable(output.recent_movements.map((m) => ({ on: m.on, what: m.kind, change: m.change, by: m.by, note: m.order_no ?? m.reason })))}`,
  ];
  return markUntrusted({ content: [{ type: "text", text: text.filter(Boolean).join("\n\n") }], structuredContent: output }, UNTRUSTED);
}

type Changes = Partial<Product> & { prices?: { supplier: string; unit_cost: number; min_order?: number; supplier_code?: string | null }[]; preferred_supplier?: string };

// Old to new, for the person who confirms. Only what would really change.
function describeChanges(input: Changes, now: Product, prices: Price[], currency: string): string[] {
  const show = (value: string | number | null | undefined) => (value === null || value === undefined ? "none" : typeof value === "string" ? quoted(value) : String(value));
  const changes: string[] = [];
  const compare = (label: string, before: string | number | null | undefined, after: string | number | null | undefined) => {
    if (after !== undefined && after !== before) changes.push(`${label} from ${show(before)} to ${show(after)}`);
  };
  compare("name", now.name, input.name);
  compare("category", now.category, input.category);
  compare("unit", now.unit, input.unit);
  compare("reorder point", now.reorder_point, input.reorder_point);
  // saveProduct lifts the target when only the reorder point goes above it.
  compare("target level", now.target_level, input.target_level ?? Math.max(now.target_level, input.reorder_point ?? 0));
  for (const price of input.prices ?? []) {
    const old = prices.find((p) => p.supplier.toLowerCase() === price.supplier.toLowerCase());
    if (!old) {
      changes.push(`new price from ${quoted(price.supplier)}: ${money(currency, price.unit_cost)}, at least ${price.min_order ?? 1}`);
      continue;
    }
    if (old.unit_cost !== price.unit_cost) changes.push(`${quoted(old.supplier)} price from ${money(currency, old.unit_cost)} to ${money(currency, price.unit_cost)}`);
    compare(`${quoted(old.supplier)} minimum order`, old.min_order, price.min_order);
    compare(`${quoted(old.supplier)} code`, old.supplier_code, price.supplier_code);
  }
  const preferred = prices.find((p) => p.preferred)?.supplier;
  if (input.preferred_supplier?.toLowerCase() !== preferred?.toLowerCase()) compare("preferred supplier", preferred, input.preferred_supplier);
  return changes;
}
