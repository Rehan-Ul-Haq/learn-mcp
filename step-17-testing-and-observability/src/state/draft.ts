// The shape of a draft order: one schema for the UserState Durable Object
// (src/state/user-state.ts), which checks what it is asked to store, and for
// the draft tools that come next (step 11, prompt 4), which check what the
// model sends. Same limits as create_order, so a draft that fits here can
// always be submitted as an order.

import { z } from "zod";
import { MAX_LINES, MAX_NAME_LENGTH, MAX_QUANTITY } from "../sales/create-order";

const name = z.string().trim().min(1).max(MAX_NAME_LENGTH);

export const draftLineSchema = z.strictObject({
  product: name,
  quantity: z.number().int().min(1).max(MAX_QUANTITY),
});

// One change to the draft. Every field is optional: the model can set the
// customer first and add products later, over several messages.
export const draftChangeSchema = z.strictObject({
  customer: name.optional(),
  orderDate: z.iso.date().optional(),
  items: z.array(draftLineSchema).max(MAX_LINES).default([]),
  // Step 17: products already in the draft stay when its customer changes only
  // if the user said so, such as to correct a misspelled name.
  keepProducts: z.boolean().default(false),
});
export type DraftChange = z.input<typeof draftChangeSchema>;

// Products to take out of the draft (remove_from_draft), by name.
export const removeProductsSchema = z.array(name).min(1).max(MAX_LINES);

export interface DraftLine {
  product: string;
  quantity: number;
}

export interface Draft {
  customer: string | null;
  orderDate: string | null; // YYYY-MM-DD, or null for "today" when it is submitted
  items: DraftLine[];
  // Goes up on every change and never goes back, even when the draft is
  // cleared. submit_draft clears only the version it saved (clearDraftIf).
  version: number;
  updatedAt: number | null; // milliseconds since 1970, or null if empty
}

// What addToDraft answers: the new draft, or a problem the model can fix.
// Nothing is stored when there is a problem.
export type DraftResult = { ok: true; draft: Draft } | { ok: false; problem: string };
