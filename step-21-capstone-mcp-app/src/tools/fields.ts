// The arguments the inventory tools share, so a product or an order number is
// checked and described the same way everywhere.

import { z } from "zod";
import { DEFAULT_PAGE, MAX_ITEMS, MAX_PAGE, MAX_UNITS } from "../inventory/shared";
import { plainTextField } from "../security/untrusted";

const line = (max: number) => plainTextField(z.string().trim().min(1).max(max));

export const fields = {
  product: line(200).describe("The product's code, such as HNG-075, or its exact name."),
  productCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9._/-]{0,39}$/, "A product code is 1 to 40 letters, digits, dots, dashes or slashes.")
    .describe("The company's own code for the product, such as HNG-075."),
  supplier: line(200).describe("The supplier's name, as list_suppliers shows it."),
  quantity: z.number().int().min(1).max(MAX_UNITS),
  orderNo: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^PO-\d{6}-[0-9A-Z]{5}$/, "An order number looks like PO-261227-7KQ2M.")
    .describe("The purchase order's number, such as PO-261227-7KQ2M."),
  day: z.iso.date(),
  search: line(100),
  limit: z.number().int().min(1).max(MAX_PAGE).default(DEFAULT_PAGE).describe(`How many to return, 1 to ${MAX_PAGE}. Default ${DEFAULT_PAGE}.`),
  cursor: z.string().min(1).max(1000).optional().describe("next_cursor from the previous page. Leave out for the first page."),
  line,
  text: (max: number) => plainTextField(z.string().trim().min(1).max(max), { multiline: true }),
};

// Products and quantities, for an order, a delivery or a stock movement.
export const items = (what: string) =>
  z
    .array(z.strictObject({ product: fields.product, quantity: fields.quantity.describe(what) }))
    .min(1)
    .max(MAX_ITEMS)
    .describe(`The products, each once, at most ${MAX_ITEMS}.`);
