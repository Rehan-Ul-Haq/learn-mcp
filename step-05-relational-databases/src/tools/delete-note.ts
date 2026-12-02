import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { noteIdSchema } from "../notes/schemas";
import { deleteNote, type UserNotes } from "../notes/store";

// onNotesChanged tells clients that the note:// resource list has changed.
export function registerDeleteNote(server: McpServer, notes: UserNotes, onNotesChanged: () => void): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one account note by its ID. The note cannot be recovered. " +
        "Use this only when the user asks to delete or remove a specific note. " +
        "If you only know the note's title or account, use list_notes to find the ID. " +
        "Returns the ID and title of the deleted note.",
      inputSchema: z.object({ id: noteIdSchema }),
      outputSchema: z.object({
        id: z.string().describe("The ID of the deleted note."),
        title: z.string().describe("The title of the deleted note."),
      }),
      // Destructive, so hosts ask the user first. Idempotent, because deleting
      // the same note twice leaves the store in the same state.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const deleted = await deleteNote(notes, id);
      if (deleted === null) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No note has the ID '${id}', so nothing was deleted. Use list_notes to see the current notes and their IDs.`,
            },
          ],
        };
      }
      // Only when a note was really deleted: a wrong ID changed nothing.
      onNotesChanged();
      return {
        content: [{ type: "text", text: `Deleted note ${deleted.id}: ${deleted.title}` }],
        structuredContent: { id: deleted.id, title: deleted.title },
      };
    },
  );
}
