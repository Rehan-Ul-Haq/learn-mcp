// Small helpers the tools share: a text table for the summary the model reads,
// and one way to turn a database failure into a tool error.

import type { CallToolResult } from "@modelcontextprotocol/server";
import { DatabaseError } from "./db/client";
import { withErrorType } from "./security/outcome";
import { oneLine } from "./security/untrusted";

type Cell = string | number | boolean | null;

// A Markdown table, so the text summary reads well in any chat client.
//
// Cells often hold text other people wrote. Each becomes one plain line
// (oneLine: no line breaks, control or direction characters), so a name like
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

export function money(currency: string, amount: number): string {
  return `${currency} ${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// The answer when a rule said no: the reason, and that nothing happened. The
// reason can repeat a name somebody typed, so it is kept to plain characters.
export function problemResult(reason: string): CallToolResult {
  const text = reason.split("\n").map((line) => oneLine(line, 1000)).join("\n");
  return { isError: true, content: [{ type: "text", text: `${text}\nNothing was changed.` }] };
}

// A database failure becomes an error result the model can explain or retry.
// DatabaseError's message is safe to show (no connection string, SQL or rows).
// Anything else is a bug, so it is thrown and the SDK reports it.
export function databaseErrorResult(error: unknown): CallToolResult {
  if (!(error instanceof DatabaseError)) throw error;
  return withErrorType({ isError: true, content: [{ type: "text", text: error.message }] }, "database");
}
