// What bulk_import_orders puts on the <worker>-order-imports queue,
// and what the queue consumer accepts. One Zod schema gives the TypeScript
// type (for the producer binding in cloudflare.config.ts) and the check the
// consumer runs on every message it receives.
//
// The tenant envelope (src/tenant/names.ts) says which company and user the
// work is for. On purpose it carries no role and no database: the work runs
// later, so the consumer looks both up again, right before it saves anything.
//
// The rows stay as the CSV spelled them. Checking them is the consumer's job,
// so a bad date or quantity becomes a failed row with a reason the user can
// fix, instead of a rejected import.

import { z } from "zod";
import { tenantEnvelopeSchema } from "../tenant/names";

// The five columns, in the order the tool reads them.
export const CSV_COLUMNS = ["order_ref", "order_date", "customer", "product", "quantity"] as const;
// Rows per queue message. 50 rows of at most MAX_FIELD_LENGTH characters
// stay far below the 128 KB a queue message may hold.
export const ROWS_PER_MESSAGE = 50;
// Limits for one import. The CSV travels inside the tool call, through the
// model's context, so it has to stay small (NOTES.md: file uploads).
export const MAX_IMPORT_ROWS = 1000;
export const MAX_CSV_LENGTH = 200_000;
// A field longer than this isn't a real order line: the CSV is refused.
export const MAX_FIELD_LENGTH = 300;
export const MAX_ORDER_REF_LENGTH = 64;

const field = z.string().max(MAX_FIELD_LENGTH);

export const importRowSchema = z.strictObject({
  // As a spreadsheet numbers it: the header is row 1, the first order line row 2.
  rowNo: z.number().int().min(2).max(MAX_IMPORT_ROWS + 1),
  orderDate: field,
  customer: field,
  product: field,
  quantity: field,
});
export type ImportRow = z.infer<typeof importRowSchema>;

export const importOrderSchema = z.strictObject({
  orderRef: z.string().min(1).max(MAX_ORDER_REF_LENGTH),
  rows: z.array(importRowSchema).min(1).max(ROWS_PER_MESSAGE),
});
export type ImportOrder = z.infer<typeof importOrderSchema>;

export const orderImportMessageSchema = z.strictObject({
  // The message format's version, so a later step can change it safely.
  v: z.literal(1),
  tenant: tenantEnvelopeSchema,
  importId: z.uuid(),
  // Step 20: the rank of the plan the import was started on. The consumer stops
  // if the company has moved to a lower one since (src/billing/gate.ts).
  planRank: z.number().int().min(0),
  batchNo: z.number().int().min(1),
  orders: z
    .array(importOrderSchema)
    .min(1)
    .refine((orders) => orders.reduce((n, order) => n + order.rows.length, 0) <= ROWS_PER_MESSAGE, {
      message: `A message holds at most ${ROWS_PER_MESSAGE} rows`,
    }),
});
export type OrderImportMessage = z.infer<typeof orderImportMessageSchema>;

// Every row of a message, in row order.
export function rowsOf(message: Pick<OrderImportMessage, "orders">): (ImportRow & { orderRef: string })[] {
  return message.orders
    .flatMap((order) => order.rows.map((row) => ({ ...row, orderRef: order.orderRef })))
    .sort((a, b) => a.rowNo - b.rowNo);
}
