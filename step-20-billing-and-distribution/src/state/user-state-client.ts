// The ONE way the server reaches a user's UserState Durable Object.
//
//   const state = userState(ctx);
//   const draft = await state.viewDraft();
//
// The object's name comes only from the verified tenant context: the company
// and user from the access token, after index.ts has checked the token and
// re-checked the membership in D1. No tool argument, header or model text can
// choose it, so no tool's input schema has a company or user field. Whoever
// could choose the name could read and change another user's draft, or spend
// their rate limit: the name is the only thing standing between two users'
// objects, because Cloudflare gives every name its own object and storage.
//
// tenantObjectName puts the company first (org:<orgId>:user:<userId>), so the
// same person in two companies gets two separate objects, and checks both IDs
// so neither can contain ":" and reach into another name.

import { env } from "cloudflare:workers";
import type { TenantContext } from "../tenant/context";
import { tenantObjectName } from "../tenant/names";
import type { UserState } from "./user-state";

export function userState(ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  // The binding names this Worker's own class by Worker name, so its type
  // doesn't know the class's methods. This cast gives them back; it is the
  // only place that reads the binding.
  const namespace = env.USER_STATE as DurableObjectNamespace<UserState>;
  return namespace.getByName(tenantObjectName(ctx));
}
