import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// ⚠️ DELIBERATELY BAD. This is a teaching example of how NOT to design a tool.
// It does the same job as create_note (src/tools/create-note.ts), but:
//   - its name, "save", doesn't say what it saves
//   - it has no title, no description and no parameter descriptions
//   - its schema lets almost anything through (empty text, made-up types,
//     any length)
//   - it sets no annotations, so hosts must assume the worst
//   - it answers "ok", with no ID the model could use later
//
// It is NOT registered in src/server.ts and nothing in src/index.ts imports
// it, so it is never deployed. Only test/bad-tool.test.ts registers it, on a
// throwaway server, to show what goes wrong. See the step 2 write-up,
// ../../../step-02-tool-design/bad-vs-good-tool.md.
export function registerBadSave(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "save",
    {
      inputSchema: z.object({
        text: z.string(),
        type: z.string().optional(),
      }),
    },
    async ({ text, type }) => {
      // Its own key prefix, so even by accident it can't overwrite real notes.
      await kv.put(`bad-note:${crypto.randomUUID()}`, JSON.stringify({ text, type }));
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
