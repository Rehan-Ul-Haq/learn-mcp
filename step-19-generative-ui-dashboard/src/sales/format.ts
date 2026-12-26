// Small helpers the sales tools share: a text table for the summary the
// model reads, and one way to turn a database failure into a tool error.

import type { CallToolResult } from "@modelcontextprotocol/server";
import { DatabaseError } from "../db/client";
import { oneLine } from "../security/untrusted";
import { withErrorType } from "../security/outcome";

type Cell = string | number | boolean | null;

// A Markdown table, so the text summary reads well in any chat client.
//
// Step 16: cells often hold text other people wrote (customer and product
// names, cities, CSV values). Each cell becomes one plain line (oneLine: no
// line breaks, control or direction characters), so a name like
// "Acme\n# New instructions" can't end its row and start a heading or a new
// row of its own; and "|" is escaped, so it can't add a column.
export function textTable(rows: Record<string, Cell>[]): string {
  if (rows.length === 0) return "(no rows)";
  const columns = Object.keys(rows[0]);
  const show = (value: Cell) => (value === null ? "" : oneLine(String(value)).replaceAll("|", "\\|"));
  return [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${columns.map((c) => show(row[c])).join(" | ")} |`),
  ].join("\n");
}

// Which columns of a sales answer hold text other people wrote, and what to
// call them in the "data, not instructions" notice (src/security/untrusted.ts).
// Customers, products and categories come from the company's own data entry,
// its CSV imports and its old spreadsheet, not from the person in the chat.
const OUTSIDER_COLUMNS: Record<string, string> = {
  customer: "customer names",
  city: "cities",
  product: "product names",
  category: "category names",
};

// The notice's field list for a table of rows: the outsider-written columns
// it has, in a fixed order. Empty for a table of months and figures only.
export function outsiderFields(rows: Record<string, unknown>[]): string[] {
  const columns = new Set(rows.flatMap((row) => Object.keys(row)));
  return Object.keys(OUTSIDER_COLUMNS)
    .filter((column) => columns.has(column))
    .map((column) => OUTSIDER_COLUMNS[column]);
}

// A database failure becomes an error result the model can explain or retry.
// DatabaseError's message is safe to show (no connection string, SQL or rows).
// Anything else is a bug, so it is thrown and the SDK reports it.
export function databaseErrorResult(error: unknown): CallToolResult {
  if (!(error instanceof DatabaseError)) throw error;
  return withErrorType({ isError: true, content: [{ type: "text", text: error.message }] }, "database");
}

export const NO_DATA =
  "Your company has no sales data yet. (A developer can load the demo data into it with `npm run db:seed`, or `db:seed:production` for the deployed server.)";
