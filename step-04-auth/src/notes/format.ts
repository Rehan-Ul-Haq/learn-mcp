import type { Note, NoteSummary } from "./store";

// One place that turns a note into text, so get_note and the note:// resource
// show a note the same way.

// e.g. "Price list requested for Friday (call, Karachi Foods, 2026-12-01T09:00:00.000Z) [tags: pricing, renewal]"
export function formatNoteHeading(note: NoteSummary): string {
  const tags = note.tags.length > 0 ? ` [tags: ${note.tags.join(", ")}]` : "";
  return `${note.title} (${note.kind}${note.account ? `, ${note.account}` : ""}, ${note.createdAt})${tags}`;
}

// The heading, a blank line, then the note's full text.
export function formatNoteText(note: Note): string {
  return `${formatNoteHeading(note)}\n\n${note.body}`;
}
