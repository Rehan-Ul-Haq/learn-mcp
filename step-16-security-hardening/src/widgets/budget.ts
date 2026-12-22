// How big a tool result with a screen may be.
//
// Hosts cap a tool result: claude.ai and Claude Desktop at roughly 150,000
// characters. Past the cap a host swaps the result for a short note, so the
// widget gets something it can't read and the user sees an error that says
// nothing about size (build-mcp-app skill, payload budgeting). So each result
// stays under this budget, text and structured content together, with room
// to spare.
export const RESULT_BUDGET = 120_000;

// What a result costs against the budget: its text plus its structured content.
export function resultSize(text: string, structured: unknown): number {
  return text.length + JSON.stringify(structured).length;
}

// Which tools need trimming. The column limits in the schema bound every row
// (names ≤ 200 characters, cities ≤ 100, emails short), so:
//   list_orders        ≤ 50 rows   → well under 50,000 even with every name at its limit
//   get_sales_summary  ≤ 60 rows   → the same
//   open_order_form    ≤ 200 customers and 200 products → could pass 130,000 with
//                      every name at its limit, so it trims to this budget
//                      (src/tools/open-order-form.ts) and says so (truncated).
