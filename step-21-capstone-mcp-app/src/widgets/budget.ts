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
