import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Tool names, descriptions and schemas are prompts: the model reads them to
// decide when to call the tool and what to pass.
export function registerGreet(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Greet a person by name with a short, friendly welcome message. " +
        "Use this when the user asks you to say hello to someone or to greet someone. " +
        "Returns the greeting as text.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The name of the person to greet, as they like to be addressed, e.g. 'Ayesha'."),
      }),
      outputSchema: z.object({
        greeting: z.string().describe("The greeting message."),
      }),
      // Read-only and closed-world: it changes nothing and calls no outside service.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );
}
