import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { noteTagSchema } from "../notes/schemas";

// A prompt is a message template that the USER picks (often from a slash
// menu), unlike a tool, which the model decides to call. This handler only
// builds the message: it reads nothing and changes nothing. The model then
// does the work with the notes tools and any note:// resources attached.

const SUMMARY_WINDOW_DAYS = 7;

export function buildSummarizeNotesText(tag?: string): string {
  // The schema has already lowercased the tag and limited it to letters,
  // digits and hyphens, so it can't carry extra instructions into the message.
  const scope = tag ? ` tagged "${tag}"` : "";
  const filterStep = tag ? `   Keep only notes whose tags include "${tag}".\n` : "";

  return (
    `Summarize the sales team's account notes from the last ${SUMMARY_WINDOW_DAYS} days${scope}.\n\n` +
    "How to gather the notes:\n" +
    "1. If note:// resources are attached to this conversation, start with those.\n" +
    "2. Call list_notes. It returns the newest notes first, with each note's tags, so keep passing " +
    `nextCursor as cursor until you reach notes older than ${SUMMARY_WINDOW_DAYS} days.\n` +
    filterStep +
    "3. Call get_note for each relevant note to read its full text.\n\n" +
    "How to write the summary:\n" +
    "- Group it by account, with notes that have no account under \"General\".\n" +
    "- For each account, say what happened, what was agreed and which follow-ups are open, with any dates.\n" +
    "- Cite the note ID behind each point, e.g. (note 8203999999999-1a2b3c4d).\n" +
    "- End with a short list of follow-ups still to do.\n" +
    `- If no notes match, say so plainly. Never invent a note.`
  );
}

export function registerSummarizeNotes(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize this week's notes",
      description:
        `Summarize the sales team's account notes from the last ${SUMMARY_WINDOW_DAYS} days, ` +
        "grouped by account, with next steps and open follow-ups. Optionally only notes with one tag.",
      argsSchema: z.object({
        tag: noteTagSchema
          .optional()
          .describe("Only summarize notes with this tag, e.g. 'pricing' or 'renewal'. Leave empty for all notes."),
      }),
    },
    ({ tag }) => ({
      description: tag ? `Summary of this week's notes tagged ${tag}` : "Summary of this week's notes",
      messages: [{ role: "user", content: { type: "text", text: buildSummarizeNotesText(tag) } }],
    }),
  );
}
