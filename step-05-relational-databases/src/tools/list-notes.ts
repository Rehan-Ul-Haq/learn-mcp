import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { formatNoteHeading } from "../notes/format";
import { noteSummaryOutput } from "../notes/schemas";
import { listNotes, type UserNotes } from "../notes/store";

export function registerListNotes(server: McpServer, notes: UserNotes): void {
  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List the signed-in user's own saved account notes, newest first (never other people's notes). " +
        "Use this to browse notes, to see what was recorded recently, or to find a note's ID " +
        "when you only know its title or account. " +
        "Returns each note's ID, title, kind, account, tags and creation time, but not the note text: " +
        "use get_note with an ID to read a note in full. " +
        "Returns at most `limit` notes; if `nextCursor` is not null, pass it as `cursor` to get the next page.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("How many notes to return, from 1 to 50. Defaults to 20."),
        cursor: z
          .string()
          .min(1)
          .max(1024)
          .optional()
          .describe("The `nextCursor` from a previous list_notes call, to get the next page. Omit it for the first page."),
      }),
      outputSchema: z.object({
        notes: z.array(noteSummaryOutput),
        nextCursor: z.string().nullable().describe("Pass as `cursor` for the next page; null when there are no more notes."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ limit, cursor }) => {
      let page;
      try {
        page = await listNotes(notes, limit, cursor);
      } catch {
        // KV rejects a cursor it did not issue (or one that has expired).
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "That cursor is not valid. Call list_notes again without a cursor to start from the newest notes.",
            },
          ],
        };
      }

      const lines = page.notes.map((n) => `- ${n.id}: ${formatNoteHeading(n)}`);
      const text =
        page.notes.length === 0
          ? "No notes found."
          : `${page.notes.length} note(s), newest first:\n${lines.join("\n")}` +
            (page.nextCursor ? "\nMore notes are available: pass nextCursor as cursor to see them." : "");

      return { content: [{ type: "text", text }], structuredContent: page };
    },
  );
}
