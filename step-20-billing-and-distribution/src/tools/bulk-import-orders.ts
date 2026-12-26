import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { costOf, takeUsage } from "../billing/gate";
import { forTenant } from "../db/tenant";
import { packOrders, parseOrderCsv } from "../imports/csv";
import { EARLIEST_IMPORT_DATE } from "../imports/consumer";
import { CSV_COLUMNS, MAX_CSV_LENGTH, MAX_IMPORT_ROWS, type OrderImportMessage } from "../imports/messages";
import { INSERT_IMPORT_SQL, MARK_QUEUE_FAILED_SQL } from "../imports/store";
import { MAX_LINES } from "../sales/create-order";
import { databaseErrorResult } from "../sales/format";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import type { TenantContext } from "../tenant/context";
import { refuseUnlessAdmin } from "./admin-only";
import { needs } from "../auth/scopes";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";
import { errorForLog } from "../security/log";
import { withSpan } from "../observability/spans";
import { withErrorType } from "../security/outcome";

// Step 12: imports a CSV of past orders in the background. The tool checks
// the CSV's shape, records the import, puts the orders on the
// <worker>-order-imports queue and answers at once with an import
// ID. The queue consumer (src/imports/consumer.ts) saves the orders a batch
// at a time; get_import_status reports how far it got and which rows failed.
//
// Admins only, because one call can create up to a thousand order lines. In
// order, so nothing is changed for a refused call:
//   0. the per-user write limit (step 11);
//   1. the role check;
//   2. the CSV's shape: header, columns, sizes (nothing queued if it's wrong);
//   3. record the import in Neon, so its status exists before any message;
//   4. send the messages, each carrying the tenant envelope.

// sendBatch takes at most 100 messages and 256 KB at a time.
const SEND_MAX_MESSAGES = 100;
const SEND_MAX_BYTES = 200_000;

export function registerBulkImportOrders(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "bulk_import_orders",
    {
      // Step 16: the token must carry company:admin (src/auth/scopes.ts).
      scopeChallenge: needs.admin,
      title: "Import orders from a CSV",
      description:
        "Import many past orders for the user's company from CSV text, in the background. Admins only. The first row " +
        `must be the header ${CSV_COLUMNS.join(",")}; each following row is one order line, and rows with the same ` +
        "order_ref become one order. order_date is YYYY-MM-DD (not in the future, not before " +
        `${EARLIEST_IMPORT_DATE}); customer is an existing customer's exact email or name; product an existing ` +
        `product's exact name; quantity a whole number. Up to ${MAX_IMPORT_ROWS} rows and ${MAX_LINES} lines per order. ` +
        "Prices come from each product's current list price; the CSV can't set them. Returns an import ID at once: " +
        "the orders are saved over the next minutes, so check progress and failed rows with get_import_status. Each " +
        "call starts a new import, so don't send the same CSV twice. Each row counts toward the company's monthly plan. " +
        `${CONFIRMATION_NOTE} ` +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({
        csv: z
          .string()
          .min(1)
          .max(MAX_CSV_LENGTH)
          .describe(`The CSV text, header first, at most ${MAX_CSV_LENGTH} characters. Use the user's file as it is.`),
        confirmation: confirmationArgument,
      }),
      outputSchema: z.object({
        import_id: z.uuid(),
        rows_queued: z.number().int(),
        orders_queued: z.number().int(),
        messages_sent: z.number().int(),
      }),
      // It adds orders and changes nothing that exists: not destructive. Not
      // idempotent: the same CSV sent twice is imported twice.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ csv, confirmation }, call) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      const refused = refuseUnlessAdmin(ctx, "import orders");
      if (refused) return refused;

      const parsed = parseOrderCsv(csv);
      if (!parsed.ok) return problemResult(parsed.message);

      // Step 20: an import that doesn't fit the plan isn't even asked about.
      const cost = await costOf(ctx, "import_rows", parsed.rows);
      if (!cost.ok) return cost.result;

      // Step 16 (SECURITY.md R2): an import can't be undone in one step; the
      // person types IMPORT. Bound to this exact CSV, and single use, so the
      // same confirmation can never import it twice.
      const confirmed = await confirmAction(
        ctx,
        {
          tool: "bulk_import_orders",
          args: { csv },
          action: `Import ${parsed.orders.length} order(s) (${parsed.rows} CSV row(s)) into your company's sales data, in the background. They can't be removed in one step. ${cost.text}`,
          typeThis: "IMPORT",
        },
        call,
        confirmation,
      );
      if (!confirmed.confirmed) return confirmed.result;
      // Taken only now, after the person agreed; given back if nothing is queued.
      const rows = await takeUsage(ctx, { import_rows: parsed.rows });
      if (!rows.ok) return rows.result;

      const importId = crypto.randomUUID();
      const requestId = crypto.randomUUID();
      const batches = packOrders(parsed.orders);
      try {
        await forTenant(
          ctx,
          (db) => db.query(INSERT_IMPORT_SQL, [ctx.orgId, importId, ctx.userId, requestId, parsed.rows, parsed.orders.length]),
          { write: true },
        );
      } catch (error) {
        await rows.giveBack();
        return databaseErrorResult(error);
      }

      // The tenant envelope: the company and user from the verified token, and
      // this call's request ID to follow the work through the logs.
      const messages: OrderImportMessage[] = batches.map((orders, i) => ({
        v: 1,
        tenant: { orgId: ctx.orgId, userId: ctx.userId, requestId },
        importId,
        planRank: rows.plan.rank,
        batchNo: i + 1,
        orders,
      }));
      try {
        for (const chunk of sendChunks(messages)) {
          const about = { "messaging.destination.name": "order-imports", "messaging.batch.message_count": chunk.length, "stockroom.request_id": requestId };
          await withSpan("queue.send", about, () => env.ORDER_IMPORTS.sendBatch(chunk.map((body) => ({ body, contentType: "json" }))));
        }
      } catch (error) {
        // Some messages may already be on the queue. Marking the import
        // stops the consumer from saving them (it treats queue_failed like a
        // refusal), so the user can simply import the CSV again.
        await rows.giveBack();
        console.error({ event: "import.send_failed", importId, requestId, ...errorForLog(error) });
        await forTenant(
          ctx,
          (db) => db.query(MARK_QUEUE_FAILED_SQL, [ctx.orgId, importId, "The orders couldn't be queued; nothing was imported."]),
          { write: true },
        ).catch(() => {});
        return withErrorType(problemResult("The import couldn't be queued, so nothing will be imported. Try again in a minute."), "queue");
      }

      console.log({ event: "import.queued", importId, requestId, rows: parsed.rows, orders: parsed.orders.length, messages: messages.length });
      const result = { import_id: importId, rows_queued: parsed.rows, orders_queued: parsed.orders.length, messages_sent: messages.length };
      return {
        content: [
          {
            type: "text",
            text:
              `Import ${importId} started: ${parsed.rows} rows (${parsed.orders.length} orders) are queued and will be ` +
              "saved in the background over the next minutes. Check progress and any failed rows with " +
              `get_import_status (import_id ${importId}).`,
          },
        ],
        structuredContent: result,
      };
    },
  );
}

// Splits the messages into sendBatch calls within the queue's limits.
function sendChunks(messages: OrderImportMessage[]): OrderImportMessage[][] {
  const chunks: OrderImportMessage[][] = [];
  let current: OrderImportMessage[] = [];
  let bytes = 0;
  for (const message of messages) {
    const size = JSON.stringify(message).length;
    if (current.length > 0 && (current.length === SEND_MAX_MESSAGES || bytes + size > SEND_MAX_BYTES)) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(message);
    bytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function problemResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: `${message} Nothing was imported.` }] };
}
