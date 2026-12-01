import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { noteIdSchema, noteOutput } from "../notes/schemas";
import { getNote } from "../notes/store";

export function registerGetNote(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "get_note",
    {
      title: "Read an account note",
      description:
        "Read one account note in full, including its text. " +
        "Use this when the user wants the details of a specific note and you have its ID. " +
        "If you only know the note's title or account, use list_notes to find the ID. " +
        "Returns the note's title, text, kind, account and creation time.",
      inputSchema: z.object({ id: noteIdSchema }),
      outputSchema: noteOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await getNote(kv, id);
      if (note === null) {
        // A wrong or stale ID is the model's to fix, so say how.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No note has the ID '${id}'. It may have been deleted. Use list_notes to see the current notes and their IDs.`,
            },
          ],
        };
      }

      const heading = `${note.title} (${note.kind}${note.account ? `, ${note.account}` : ""}, ${note.createdAt})`;
      return {
        content: [{ type: "text", text: `${heading}\n\n${note.body}` }],
        structuredContent: { ...note },
      };
    },
  );
}
