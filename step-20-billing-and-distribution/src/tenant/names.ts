// Names and messages that carry the company. Everything the server stores or
// sends outside Postgres uses these, so two companies can never share an entry
// and background work always knows whose it is.

import { z } from "zod";
import type { TenantContext } from "./context";

// A company or user ID. The same rule as the tenant_id domain in the database
// (migration 0004). It has no ":", which separates the parts of a name below.
export const TENANT_ID = /^[A-Za-z0-9_-]{1,64}$/;

// One part of a KV key, after the company. No ":" here either: otherwise
// ("a:b") and ("a", "b") would make the same key.
const KEY_PART = /^[A-Za-z0-9_.-]+$/;
const MAX_KEY_LENGTH = 512; // Workers KV's limit, in bytes (these are all one-byte characters)

// A Workers KV key: tenantKey(ctx, "settings") is "org:<orgId>:settings".
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: [string, ...string[]]): string {
  if (parts.length === 0) throw new Error("tenantKey: name what the key is for");
  if (!parts.every((part) => KEY_PART.test(part))) throw new Error("tenantKey: a part is empty or has a character that isn't allowed");
  const key = ["org", checkId(ctx.orgId), ...parts].join(":");
  if (key.length > MAX_KEY_LENGTH) throw new Error("tenantKey: the key is too long");
  return key;
}

// A Durable Object's name, for one user in one company. The same person in two
// companies gets two separate objects.
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return `org:${checkId(ctx.orgId)}:user:${checkId(ctx.userId)}`;
}

// Step 20: the Durable Object that counts one company's monthly usage. From the
// company alone, so everyone in it shares one count and no other company does.
export function companyObjectName(ctx: Pick<TenantContext, "orgId">): string {
  return `org:${checkId(ctx.orgId)}`;
}

// Travels with every queue message, Workflow run, task and event (steps 12 to
// 15). It has no role on purpose: the work may run much later, so its handler
// must look up the user's current membership and role before acting.
// A schema as well as a type, so a handler can check what it receives.
export const tenantEnvelopeSchema = z.strictObject({
  orgId: z.string().regex(TENANT_ID),
  userId: z.string().regex(TENANT_ID),
  requestId: z.string().min(1).max(128),
});
export type TenantEnvelope = z.infer<typeof tenantEnvelopeSchema>;

// The IDs come from a verified token, so a bad one is a bug in our own code.
// The message leaves the value out, because errors end up in logs.
function checkId(id: string): string {
  if (!TENANT_ID.test(id)) throw new Error("A company or user ID is malformed");
  return id;
}
