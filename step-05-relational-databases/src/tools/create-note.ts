import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  noteAccountSchema,
  noteBodySchema,
  noteKindSchema,
  noteSummaryOutput,
  noteTagsSchema,
  noteTitleSchema,
} from "../notes/schemas";
import { createNote, type UserNotes } from "../notes/store";

// onNotesChanged tells clients that the note:// resource list has changed.
export function registerCreateNote(server: McpServer, notes: UserNotes, onNotesChanged: () => void): void {
  server.registerTool(
    "create_note",
    {
      title: "Create an account note",
      description:
        "Save a new account note for the signed-in user, such as a summary of a call, a meeting, " +
        "an email or a follow-up to do later. Notes are private: only the user who saved a note can see it. " +
        "Use this when the user asks to record, save, log or write down something about a customer or account. " +
        "Each call creates one new note; it never changes an existing note. " +
        "Returns the new note's ID, title, kind, account, tags and creation time.",
      inputSchema: z.object({
        title: noteTitleSchema,
        body: noteBodySchema,
        kind: noteKindSchema.default("general"),
        account: noteAccountSchema.optional(),
        tags: noteTagsSchema.optional(),
      }),
      // The summary, not the full note: the model just wrote the body, so
      // echoing up to 4,000 characters back would only fill its context.
      outputSchema: noteSummaryOutput,
      // Not idempotent: calling it twice saves two notes.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      const { body: _body, ...summary } = await createNote(notes, input);
      // Only after the note is saved, so clients never re-list too early.
      onNotesChanged();
      return {
        content: [{ type: "text", text: `Saved note ${summary.id}: ${summary.title}` }],
        structuredContent: summary,
      };
    },
  );
}
