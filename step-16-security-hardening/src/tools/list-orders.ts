import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { databaseErrorResult, NO_DATA, textTable } from "../sales/format";
import {
  containsPattern,
  DEFAULT_PAGE_SIZE,
  decodeCursor,
  encodeCursor,
  LIST_ORDERS_SQL,
  MAX_PAGE_SIZE,
  MAX_SEARCH_LENGTH,
} from "../sales/orders";
import { listOrdersOutput, type OrderRow } from "../widgets/contracts";
import { ORDERS_TABLE_URI } from "../widgets/uris";
import { appToolScope, needs } from "../auth/scopes";
import { markUntrusted } from "../security/untrusted";

// Lists the caller's company's orders, newest first, one page at a time.
//
// A page is small on purpose (20 by default, 50 at most): the result goes
// into the model's context, and a whole order history would crowd out the
// conversation. Each order is one summary row (who, when, how many lines and
// units, the total), not its lines. For totals over many orders, the model
// should use get_sales_summary instead of paging through everything.
//
// Step 9: in apps that show screens, the result also appears as the orders
// table widget (widgets/orders-table/), whose Next and Previous buttons call
// this same tool through the host. The text answer below stays, for the model
// and for apps that show no screens.

const isoDate = z.iso.date(); // YYYY-MM-DD, a real calendar day
const search = z.string().trim().min(1).max(MAX_SEARCH_LENGTH);

export function registerListOrders(server: McpServer, ctx: TenantContext): void {
  // registerAppTool is the SDK's registerTool plus the widget link: it also
  // writes the older _meta["ui/resourceUri"] key, for hosts that still read it.
  registerAppTool(
    server,
    "list_orders",
    {
      // Step 16: the token must carry sales:read (src/auth/scopes.ts).
      ...appToolScope(needs.read),
      title: "List orders",
      description:
        "List the user's company's orders, newest first, one page at a time: order number, date, customer, city, " +
        "number of lines, units and order total in Pakistani rupees (Rs). Optionally filter by a date range, a " +
        "customer (part of their name or email) and a product (part of its name); filters combine. " +
        `Returns up to ${DEFAULT_PAGE_SIZE} orders by default (at most ${MAX_PAGE_SIZE}). When more match, the result ` +
        "has a next_cursor: pass it back as cursor, with the same filters, to get the next page. Use this when the " +
        "user wants to see, browse, find or check individual orders: recent orders, a customer's orders, orders " +
        "for a product, or orders in a date range. The orders appear as a table the user can page through. For " +
        "totals, trends or rankings use get_sales_summary instead of paging through every order; to enter a new " +
        "order use open_order_form.",
      inputSchema: z.strictObject({
        from: isoDate.optional().describe("First day to include, as YYYY-MM-DD. Omit to start from the first order."),
        to: isoDate.optional().describe("Last day to include, as YYYY-MM-DD. Omit to go up to the latest order."),
        customer: search
          .optional()
          .describe("Only orders from customers whose name or email contains this text (not case-sensitive)."),
        product: search
          .optional()
          .describe("Only orders with at least one line for a product whose name contains this text."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_PAGE_SIZE)
          .default(DEFAULT_PAGE_SIZE)
          .describe(`How many orders per page, from 1 to ${MAX_PAGE_SIZE}. Defaults to ${DEFAULT_PAGE_SIZE}.`),
        cursor: z
          .string()
          .max(200)
          .optional()
          .describe("The next_cursor from the previous page, unchanged. Omit for the first page."),
      }),
      outputSchema: listOrdersOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: ORDERS_TABLE_URI } },
    },
    async ({ from, to, customer, product, limit, cursor }) => {
      if (from && to && from > to) {
        return {
          isError: true,
          content: [{ type: "text", text: `The date range is backwards: from (${from}) is after to (${to}).` }],
        };
      }
      const after = cursor === undefined ? null : decodeCursor(cursor);
      if (cursor !== undefined && after === null) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "That cursor isn't one this tool gave out. Pass next_cursor back unchanged, or omit cursor to start from the first page.",
            },
          ],
        };
      }

      try {
        const rows = await forTenant(ctx, async (db) => {
          const result = await db.query<OrderRow>(LIST_ORDERS_SQL, [
            ctx.orgId, //                                $1: the company, from the token
            from ?? null, //                                  $2
            to ?? null, //                                    $3
            customer ? containsPattern(customer) : null, //   $4
            product ? containsPattern(product) : null, //     $5
            after?.d ?? null, //                              $6
            after?.n ?? null, //                              $7
            limit + 1, //                                     $8: one extra, to know if more exist
          ]);
          return result.rows;
        });

        const orders = rows.slice(0, limit);
        const last = orders.at(-1);
        const next_cursor = rows.length > limit && last ? encodeCursor({ d: last.order_date, n: last.order_no }) : null;
        // Step 16: customer names and cities are other people's text, so the
        // result is marked as data (src/security/untrusted.ts); the table
        // shows each one on one plain line.
        return markUntrusted(
          {
            content: [{ type: "text", text: summaryText(orders, next_cursor, { from, to, customer, product }, cursor) }],
            structuredContent: { orders, next_cursor },
          },
          orders.length > 0 ? ["customer names", "cities"] : [],
        );
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}

// What the model reads: the filters in words, the page as a table, its total,
// and whether to ask for more.
function summaryText(
  orders: OrderRow[],
  nextCursor: string | null,
  filters: { from?: string; to?: string; customer?: string; product?: string },
  cursor: string | undefined,
): string {
  const parts = [
    filters.from || filters.to ? `${filters.from ?? "start"} to ${filters.to ?? "latest"}` : "",
    filters.customer ? `customer contains "${filters.customer}"` : "",
    filters.product ? `product contains "${filters.product}"` : "",
  ].filter(Boolean);
  const filtered = parts.length > 0 ? ` (${parts.join("; ")})` : "";

  if (orders.length === 0) {
    if (cursor) return `No more orders${filtered}.`;
    return parts.length > 0 ? `No orders match${filtered}. Try wider filters, or none: if that finds nothing either, the company has no sales data yet.` : NO_DATA;
  }
  const pageTotal = orders.reduce((sum, o) => sum + o.total, 0);
  return (
    `Orders${filtered}, newest first, amounts in Rs:\n\n${textTable(orders)}\n\n` +
    `${orders.length} orders on this page, together Rs ${Math.round(pageTotal * 100) / 100}. ` +
    (nextCursor
      ? `More orders match: call list_orders again with the same filters and cursor "${nextCursor}".`
      : "That's all of them.")
  );
}
