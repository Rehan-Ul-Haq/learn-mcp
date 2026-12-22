// Small helpers the sales tools share: a text table for the summary the
// model reads, and one way to turn a database failure into a tool error.

import type { CallToolResult } from "@modelcontextprotocol/server";
import { DatabaseError } from "../db/client";

type Cell = string | number | boolean | null;

// A Markdown table, so the text summary reads well in any chat client.
export function textTable(rows: Record<string, Cell>[]): string {
  if (rows.length === 0) return "(no rows)";
  const columns = Object.keys(rows[0]);
  const show = (value: Cell) => (value === null ? "" : String(value).replaceAll("|", "\\|"));
  return [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${columns.map((c) => show(row[c])).join(" | ")} |`),
  ].join("\n");
}

// A database failure becomes an error result the model can explain or retry.
// DatabaseError's message is safe to show (no connection string, SQL or rows).
// Anything else is a bug, so it is thrown and the SDK reports it.
export function databaseErrorResult(error: unknown): CallToolResult {
  if (!(error instanceof DatabaseError)) throw error;
  return { isError: true, content: [{ type: "text", text: error.message }] };
}

export const NO_DATA =
  "Your company has no sales data yet. (A developer can load the demo data into it with `npm run db:seed`, or `db:seed:production` for the deployed server.)";
