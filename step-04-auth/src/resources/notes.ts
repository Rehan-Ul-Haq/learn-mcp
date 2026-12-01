import { type McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { formatNoteText } from "../notes/format";
import { getNote, listNotes, NOTE_ID_PATTERN, type UserNotes } from "../notes/store";

// Each note is also a resource at note://<id>. A resource is read, not called:
// the host app (usually because the user picked it) decides which notes to
// attach to the conversation, whereas the model decides when to call get_note.

const MIME_TYPE = "text/markdown";

// The template's list callback gets no cursor from the SDK (it merges every
// template's list into one resources/list answer), so we cap the list at the
// newest notes. Older notes can still be read by URI, or found with list_notes.
const RESOURCE_LIST_LIMIT = 50;

export function registerNoteResources(server: McpServer, notes: UserNotes): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        // Reads only KV metadata (one KV call), never each note's body.
        const page = await listNotes(notes, RESOURCE_LIST_LIMIT);
        return {
          resources: page.notes.map((note) => ({
            uri: `note://${note.id}`,
            name: `note-${note.id}`,
            title: note.title,
            description:
              `${note.kind} note${note.account ? ` about ${note.account}` : ""}, ${note.createdAt}` +
              (note.tags.length > 0 ? `, tagged ${note.tags.join(", ")}` : ""),
            mimeType: MIME_TYPE,
            annotations: { lastModified: note.createdAt },
          })),
        };
      },
    }),
    {
      title: "Account note",
      description:
        "One of the signed-in user's own saved account notes (a call, meeting, email, follow-up or general note), " +
        "as Markdown: a heading with its title, kind, account, creation time and tags, then the full note text.",
      mimeType: MIME_TYPE,
      // Not cacheable, and never shared between callers: notes change at any
      // time, and each user sees only their own (step 4).
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    async (uri, { id }) => {
      // The spec says servers MUST validate resource URIs. A template variable
      // can arrive as a list, so accept only a single, well-formed note ID.
      const noteId = typeof id === "string" ? id : undefined;
      const note = noteId && NOTE_ID_PATTERN.test(noteId) ? await getNote(notes, noteId) : null;
      if (note === null) {
        // Answers JSON-RPC -32602, as the spec requires for a missing resource.
        throw new ResourceNotFoundError(
          uri.href,
          `No note at ${uri.href}. It may have been deleted. List resources (or call list_notes) to see the current notes.`,
        );
      }
      return {
        contents: [{ uri: uri.href, mimeType: MIME_TYPE, text: formatNoteText(note) }],
      };
    },
  );
}
