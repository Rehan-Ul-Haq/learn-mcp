// Names and messages that carry the company. Everything the server counts or
// sends outside Postgres uses these, so two companies can never share an entry
// and background work always knows whose it is.

import { z } from "zod";
import type { TenantContext } from "./context";

// A company or user ID. The same rule as the tenant_id domain in the database
// (migration 0001). It has no ":", which separates the parts of a name below.
export const TENANT_ID = /^[A-Za-z0-9_-]{1,64}$/;

// One user in one company, for the rate limits (src/security/rate-limit.ts).
// The same person in two companies is counted twice, separately.
export function tenantUserName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return `org:${checkId(ctx.orgId)}:user:${checkId(ctx.userId)}`;
}

// The Workflow run that watches one order (src/reminders/). The same order number
// can exist in two companies, so the company is part of the name. "_" and not
// ":", which Workflows doesn't allow. An order number always has 15 characters,
// so two different pairs can't give one name.
export function orderRunName(ctx: Pick<TenantContext, "orgId">, orderNo: string): string {
  return `order_${checkId(ctx.orgId)}_${orderNo}`;
}

// Travels with every Workflow run. It has no role on purpose: the work may run
// days later, so its handler must look up who has which role before acting.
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
