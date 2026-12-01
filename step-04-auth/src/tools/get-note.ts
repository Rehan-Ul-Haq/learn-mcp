import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { formatNoteText } from "../notes/format";
import { noteIdSchema, noteOutput } from "../notes/schemas";
import { getNote, type UserNotes } from "../notes/store";

export function registerGetNote(server: McpServer, notes: UserNotes): void {
  server.registerTool(
    "get_note",
    {
      title: "Read an account note",
      description:
        "Read one account note in full, including its text. " +
        "Use this when the user wants the details of a specific note and you have its ID. " +
        "If you only know the note's title or account, use list_notes to find the ID. " +
        "Returns the note's title, text, kind, account, tags and creation time.",
      inputSchema: z.object({ id: noteIdSchema }),
      outputSchema: noteOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await getNote(notes, id);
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

      return {
        content: [{ type: "text", text: formatNoteText(note) }],
        structuredContent: { ...note },
      };
    },
  );
}
