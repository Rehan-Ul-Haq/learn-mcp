import { z } from "zod";
import { MAX_TAGS, NOTE_ID_PATTERN, NOTE_KINDS, TAG_PATTERN } from "./store";

// Shared Zod schemas for the notes tools. The model reads every .describe()
// text, so these double as instructions for how to fill each field.

// Rejects control characters (newlines, tabs and the like) in one-line fields.
// This keeps titles and account names tidy in a list, and keeps their KV
// metadata safely under its 1,024-byte limit.
const SINGLE_LINE = /^[^\x00-\x1f\x7f]+$/;

export const noteIdSchema = z
  .string()
  .trim()
  .regex(NOTE_ID_PATTERN, "Note IDs look like '8203999999999-1a2b3c4d'. Get one from list_notes.")
  .describe("The note's ID, exactly as returned by list_notes or create_note, e.g. '8203999999999-1a2b3c4d'.");

export const noteTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(SINGLE_LINE, "The title must be a single line.")
  .describe("A short one-line title that says what the note is about, e.g. 'Price list requested for Friday'.");

export const noteBodySchema = z
  .string()
  .trim()
  .min(1)
  .max(4000)
  .describe("The full note text: what happened, what was agreed and any next steps. Line breaks are allowed.");

export const noteKindSchema = z
  .enum(NOTE_KINDS)
  .describe(
    "What the note records: 'call' (a phone call), 'meeting', 'email', " +
      "'follow_up' (something to do later) or 'general' (anything else).",
  );

export const noteAccountSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(SINGLE_LINE, "The account name must be a single line.")
  .describe("The customer account the note is about, e.g. 'Karachi Foods'. Omit it if the note is not about one account.");

// Lowercased before checking, so "Pricing" and "pricing" are the same tag.
export const noteTagSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(TAG_PATTERN, "A tag is 1 to 24 lowercase letters, digits or hyphens, starting with a letter or digit, e.g. 'pricing'.")
  .describe("A short label, e.g. 'pricing', 'renewal' or 'q4-target': lowercase letters, digits and hyphens, up to 24 characters.");

export const noteTagsSchema = z
  .array(noteTagSchema)
  .max(MAX_TAGS)
  .describe(
    `Up to ${MAX_TAGS} short labels that group related notes across accounts, e.g. ["pricing", "renewal"]. ` +
      "Reuse tags already seen in list_notes rather than inventing near-duplicates. Omit it if no tag fits.",
  );

// Output shapes, shared by the tools' outputSchema declarations.
export const noteSummaryOutput = z.object({
  id: z.string().describe("The note's ID, for get_note or delete_note."),
  title: z.string(),
  kind: z.enum(NOTE_KINDS),
  account: z.string().nullable().describe("The customer account, or null if none."),
  tags: z.array(z.string()).describe("The note's tags; empty if it has none."),
  createdAt: z.string().describe("When the note was created, as an ISO 8601 timestamp in UTC."),
});

export const noteOutput = noteSummaryOutput.extend({
  body: z.string().describe("The full note text."),
});
