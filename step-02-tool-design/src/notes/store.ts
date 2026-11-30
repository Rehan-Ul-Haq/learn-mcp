// All reads and writes of notes go through this file, so the tools never
// touch KV keys directly.
//
// Notes live in Workers KV, never in the Worker's memory: Cloudflare runs many
// copies of this Worker in many places, and any copy may answer the next call.
// KV is shared by all of them. It is eventually consistent (a change can take
// up to a minute to reach other locations), which is fine for notes.

export const NOTE_KINDS = ["call", "meeting", "email", "follow_up", "general"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export interface Note {
  id: string;
  title: string;
  body: string;
  kind: NoteKind;
  account: string | null;
  createdAt: string; // ISO 8601, UTC
}

// What list_notes shows: everything except the (possibly long) body.
export type NoteSummary = Omit<Note, "body">;

// Stored as KV metadata next to each note, so listing notes needs one KV
// call instead of one read per note. KV caps metadata at 1,024 bytes, which
// the length limits in schemas.ts keep us well under.
type NoteMetadata = Omit<NoteSummary, "id">;

const KEY_PREFIX = "note:";
const keyFor = (id: string) => `${KEY_PREFIX}${id}`;

// KV lists keys in alphabetical order. Starting each ID with the milliseconds
// left until a far-future moment makes newer notes sort first, so list_notes
// returns the newest notes without reading every key. The random suffix keeps
// two notes created in the same millisecond apart.
const FAR_FUTURE_MS = 9_999_999_999_999; // the year 2286
export const NOTE_ID_PATTERN = /^\d{13}-[0-9a-f]{8}$/;

function newNoteId(nowMs: number): string {
  const timePart = String(FAR_FUTURE_MS - nowMs).padStart(13, "0");
  const randomPart = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  return `${timePart}-${randomPart}`;
}

export async function listNotes(
  kv: KVNamespace,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const page = await kv.list<NoteMetadata>({ prefix: KEY_PREFIX, limit, cursor });
  const notes = page.keys.flatMap((key) =>
    // Every note is written with metadata by createNote, so a key without it
    // is not one of ours; skip it rather than show a half-empty note.
    key.metadata ? [{ id: key.name.slice(KEY_PREFIX.length), ...key.metadata }] : [],
  );
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  return kv.get<Note>(keyFor(id), "json");
}

export async function createNote(
  kv: KVNamespace,
  input: { title: string; body: string; kind: NoteKind; account?: string },
): Promise<Note> {
  const now = Date.now();
  const note: Note = {
    id: newNoteId(now),
    title: input.title,
    body: input.body,
    kind: input.kind,
    account: input.account ?? null,
    createdAt: new Date(now).toISOString(),
  };
  const metadata: NoteMetadata = {
    title: note.title,
    kind: note.kind,
    account: note.account,
    createdAt: note.createdAt,
  };
  await kv.put(keyFor(note.id), JSON.stringify(note), { metadata });
  return note;
}

// Returns the deleted note, or null if there was no note with that ID.
// KV's delete succeeds even for a missing key, so we read first to be able
// to tell the model that the ID was wrong.
export async function deleteNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const note = await getNote(kv, id);
  if (note === null) return null;
  await kv.delete(keyFor(id));
  return note;
}
