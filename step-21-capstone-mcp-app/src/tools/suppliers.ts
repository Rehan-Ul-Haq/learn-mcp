import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needs } from "../auth/scopes";
import { forTenant } from "../db/tenant";
import { findSupplier, listSuppliers, saveSupplier, type Supplier, type SupplierChanges } from "../inventory/products";
import { dayIn, decodeCursor, encodeCursor } from "../inventory/shared";
import { databaseErrorResult, problemResult, textTable } from "../results";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";
import { markUntrusted, quoted } from "../security/untrusted";
import type { TenantContext } from "../tenant/context";
import { settingsIn } from "../tenant/settings";
import { fields } from "./fields";
import { MANAGERS_ONLY, refuseUnlessManager } from "./manager-only";

const supplier = z.object({
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  lead_time_days: z.number().int().describe("Days from sending an order to its delivery."),
  payment_terms: z.string().nullable(),
  notes: z.string().nullable(),
});
const UNTRUSTED = ["supplier names", "contact details", "payment terms", "supplier notes"];

export function registerSuppliers(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "list_suppliers",
    {
      scopeChallenge: needs.read,
      title: "List suppliers",
      description:
        "List the company's suppliers: contact, lead time, payment terms, notes, how many products they sell us, and how many orders " +
        "are open or late. Use it for 'who sells us screws?' (product), 'what are their payment terms?' or 'how do I reach them?'. " +
        "For prices use get_product.",
      inputSchema: z.strictObject({
        search: fields.search.optional().describe("Part of the supplier's name."),
        product: fields.search.optional().describe("Only suppliers with a price for a product whose code or name contains this."),
        limit: fields.limit,
        cursor: fields.cursor,
      }),
      outputSchema: z.object({
        suppliers: z.array(supplier.extend({ products: z.number().int(), open_orders: z.number().int(), late_orders: z.number().int() })),
        next_cursor: z.string().nullable(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ search, product, limit, cursor }): Promise<CallToolResult> => {
      const after = decodeCursor(z.object({ name: z.string().max(200) }), cursor);
      if (!after.ok) return problemResult(after.problem);
      try {
        const page = await forTenant(ctx, async (db) =>
          listSuppliers(db, ctx.orgId, { search, product, after: after.value?.name, limit, today: dayIn((await settingsIn(db, ctx.orgId)).time_zone) }),
        );
        const next_cursor = page.more ? encodeCursor({ name: page.rows.at(-1)!.name.toLowerCase() }) : null;
        const text =
          page.rows.length === 0
            ? "No supplier matches."
            : `${page.rows.length} supplier(s):\n\n` +
              textTable(
                page.rows.map((s) => ({
                  name: s.name,
                  email: s.email,
                  phone: s.phone,
                  "lead time": `${s.lead_time_days} day(s)`,
                  terms: s.payment_terms,
                  products: s.products,
                  "open orders": s.open_orders,
                  late: s.late_orders,
                  notes: s.notes,
                })),
              ) +
              (next_cursor ? "\n\nThere are more: pass next_cursor as cursor." : "");
        return markUntrusted({ content: [{ type: "text", text }], structuredContent: { suppliers: page.rows, next_cursor } }, page.rows.length > 0 ? UNTRUSTED : []);
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );

  server.registerTool(
    "save_supplier",
    {
      scopeChallenge: needs.admin,
      title: "Add or change a supplier",
      description:
        "Add a supplier, or change one that exists, found by its name. When changing, send only what changes; null clears a field. " +
        "What a supplier charges is saved with save_product, or for many products with import_list. " +
        `${MANAGERS_ONLY} Adding is saved at once. Changing an existing supplier must be confirmed. ${CONFIRMATION_NOTE}`,
      inputSchema: z.strictObject({
        name: fields.line(200).describe("The supplier's name. For a change, its current name."),
        new_name: fields.line(200).optional().describe("Only to rename an existing supplier."),
        email: z.email().max(254).nullable().optional().describe("Where orders are sent."),
        phone: fields.line(40).nullable().optional(),
        lead_time_days: z.number().int().min(0).max(365).optional().describe("Days from sending an order to its delivery. 7 if left out for a new supplier."),
        payment_terms: fields.line(200).nullable().optional().describe("Such as '30 days' or 'cash on delivery'."),
        notes: fields.text(2000).nullable().optional().describe("Anything else worth knowing, for the company's own people."),
        confirmation: confirmationArgument,
      }),
      outputSchema: supplier.extend({ created: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation, ...input }, call) => {
      const refused = refuseUnlessManager(ctx, "add or change suppliers");
      if (refused) return refused;
      const answer = (s: Supplier, created: boolean, headline: string): CallToolResult => {
        const details = [
          s.email && `email ${quoted(s.email)}`,
          s.phone && `phone ${quoted(s.phone)}`,
          `lead time ${s.lead_time_days} day(s)`,
          s.payment_terms && `terms ${quoted(s.payment_terms)}`,
          s.notes && `notes ${quoted(s.notes, 2000)}`,
        ];
        const { name, email, phone, lead_time_days, payment_terms, notes } = s;
        return markUntrusted(
          {
            content: [{ type: "text", text: `${headline} ${quoted(name)}: ${details.filter(Boolean).join(", ")}.` }],
            structuredContent: { name, email, phone, lead_time_days, payment_terms, notes, created },
          },
          UNTRUSTED,
        );
      };
      try {
        const now = await forTenant(ctx, (db) => findSupplier(db, ctx.orgId, input.name));
        if (now !== null) {
          const changes = describeChanges(input, now);
          if (changes.length === 0) return answer(now, false, "Already like that, so nothing was changed.");
          const confirmed = await confirmAction(
            ctx,
            {
              tool: "save_supplier",
              args: { ...input, changes }, // the old values shown are confirmed too
              action: `Change the supplier ${quoted(now.name)}: ${changes.join("; ")}.`,
              typeThis: "SAVE",
            },
            call,
            confirmation,
          );
          if (!confirmed.confirmed) return confirmed.result;
        }
        const saved = await forTenant(ctx, (db) => saveSupplier(db, ctx.orgId, input, now === null ? "add" : "change"), { write: true });
        if (!saved.ok) return problemResult(saved.problem);
        return answer(saved.value.supplier, saved.value.created, saved.value.created ? "Added" : "Changed");
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}

const LABELS = { name: "name", email: "email", phone: "phone", lead_time_days: "lead time in days", payment_terms: "payment terms", notes: "notes" } as const;

// Old to new, for the person who confirms. Only what would really change.
function describeChanges({ new_name, ...input }: SupplierChanges, now: Supplier): string[] {
  const next: Partial<Supplier> = { ...input, name: new_name };
  const show = (value: string | number | null) => (value === null ? "none" : quoted(String(value), 300));
  return (Object.keys(LABELS) as (keyof typeof LABELS)[]).flatMap((key) => {
    const after = next[key];
    return after === undefined || after === now[key] ? [] : [`${LABELS[key]} from ${show(now[key])} to ${show(after)}`];
  });
}
