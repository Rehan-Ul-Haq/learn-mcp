// All reads and writes of notes go through this file, so the tools never
// touch KV keys directly.
//
// Every note belongs to one user in one company, and its key says so:
//   org:<orgId>:user:<userId>:note:<noteId>
// The tools never build keys themselves. They get a UserNotes handle, made
// from the verified identity, and every read, list and delete stays inside
// that handle's prefix. Another user's note simply isn't there to find.
//
// Notes live in Workers KV, never in the Worker's memory: Cloudflare runs many
// copies of this Worker in many places, and any copy may answer the next call.
// KV is shared by all of them. It is eventually consistent (a change can take
// up to a minute to reach other locations), which is fine for notes.

export const NOTE_KINDS = ["call", "meeting", "email", "follow_up", "general"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

// Tags are short lowercase labels such as "pricing" or "q4-renewal", used to
// group notes across accounts (summarize_notes can filter by one). They are
// plain ASCII and capped, so they fit in the KV metadata (see below).
export const MAX_TAGS = 5;
export const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,23}$/;

export interface Note {
  id: string;
  title: string;
  body: string;
  kind: NoteKind;
  account: string | null;
  tags: string[]; // lowercase, no duplicates; empty if none
  createdAt: string; // ISO 8601, UTC
}

// What list_notes shows: everything except the (possibly long) body.
export type NoteSummary = Omit<Note, "body">;

// Stored as KV metadata next to each note, so listing notes needs one KV
// call instead of one read per note. KV caps metadata at 1,024 bytes, which
// the length limits in schemas.ts keep us under, even with tags.
// Notes saved before tags existed (step 2) have no `tags` field, so it's
// optional here and read back as [].
type NoteMetadata = Omit<NoteSummary, "id" | "tags"> & { tags?: string[] };
type StoredNote = Omit<Note, "tags"> & { tags?: string[] };

// One user's notes: the KV namespace plus the key prefix every one of their
// notes shares. Make it with userNotes(); never by hand.
export interface UserNotes {
  kv: KVNamespace;
  prefix: string;
}

// Takes the IDs from the verified identity (never from a tool argument).
// Better Auth's IDs are letters and digits; refusing a ':' means no ID can
// end one part of the key early and reach into someone else's prefix.
export function userNotes(kv: KVNamespace, owner: { orgId: string; userId: string }): UserNotes {
  for (const id of [owner.orgId, owner.userId]) {
    if (id.length === 0 || id.includes(":")) throw new Error(`Unsafe ID for a KV key: ${JSON.stringify(id)}`);
  }
  return { kv, prefix: `org:${owner.orgId}:user:${owner.userId}:note:` };
}

const keyFor = (notes: UserNotes, id: string) => `${notes.prefix}${id}`;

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
  notes: UserNotes,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  // Only this user's prefix. A cursor is tied to the prefix it was issued
  // for, so a cursor from another user's listing can't widen this one.
  const page = await notes.kv.list<NoteMetadata>({ prefix: notes.prefix, limit, cursor });
  const summaries = page.keys.flatMap((key) =>
    // Every note is written with metadata by createNote, so a key without it
    // is not one of ours; skip it rather than show a half-empty note.
    key.metadata ? [{ id: key.name.slice(notes.prefix.length), ...key.metadata, tags: key.metadata.tags ?? [] }] : [],
  );
  return { notes: summaries, nextCursor: page.list_complete ? null : page.cursor };
}

// Looks only under this user's prefix, so another user's note ID finds
// nothing: the same answer as an ID that never existed.
export async function getNote(notes: UserNotes, id: string): Promise<Note | null> {
  const stored = await notes.kv.get<StoredNote>(keyFor(notes, id), "json");
  return stored === null ? null : { ...stored, tags: stored.tags ?? [] };
}

export async function createNote(
  notes: UserNotes,
  input: { title: string; body: string; kind: NoteKind; account?: string; tags?: string[] },
): Promise<Note> {
  const now = Date.now();
  const note: Note = {
    id: newNoteId(now),
    title: input.title,
    body: input.body,
    kind: input.kind,
    account: input.account ?? null,
    // The schema already lowercases each tag; drop repeats like ["vip", "VIP"].
    tags: [...new Set(input.tags ?? [])],
    createdAt: new Date(now).toISOString(),
  };
  const metadata: NoteMetadata = {
    title: note.title,
    kind: note.kind,
    account: note.account,
    tags: note.tags,
    createdAt: note.createdAt,
  };
  await notes.kv.put(keyFor(notes, note.id), JSON.stringify(note), { metadata });
  return note;
}

// Returns the deleted note, or null if there was no note with that ID.
// KV's delete succeeds even for a missing key, so we read first to be able
// to tell the model that the ID was wrong.
export async function deleteNote(notes: UserNotes, id: string): Promise<Note | null> {
  const note = await getNote(notes, id);
  if (note === null) return null;
  await notes.kv.delete(keyFor(notes, id));
  return note;
}
