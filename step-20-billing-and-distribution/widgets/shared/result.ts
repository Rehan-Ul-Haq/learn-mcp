import type { App } from "@modelcontextprotocol/ext-apps";
import type { z } from "zod";

// Reading a tool's result, apart from useWidget.ts so that it needs no React
// and no browser: test/widget-logic.test.ts checks it on its own.

// What a tool call returns, as the host hands it to the widget.
export type ToolResult = Awaited<ReturnType<App["callServerTool"]>>;

// The text a tool sent, for errors: create_order and the rest explain what
// went wrong in words the user can act on.
export function resultText(result: ToolResult): string {
  return result.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .filter(Boolean)
    .join("\n");
}

export type Parsed<T> = { ok: true; data: T } | { ok: false; message: string };

// Reads a result with the same zod schema the tool declares as its
// outputSchema (src/widgets/contracts.ts), so a widget never draws a result
// it doesn't understand.
export function parseResult<T>(schema: z.ZodType<T>, result: ToolResult): Parsed<T> {
  if (result.isError) return { ok: false, message: resultText(result) || "The tool reported an error." };
  const parsed = schema.safeParse(result.structuredContent);
  if (!parsed.success) {
    return { ok: false, message: "This result isn't in the shape this screen expects. The answer in the chat has the details." };
  }
  return { ok: true, data: parsed.data };
}
