// The one database read that runs with no company set (step 20).
//
// Stripe's webhook arrives with no signed-in user, so forced row-level
// security hides every row from it, the checkout record included. This asks one
// narrow database function (db/migrations/0018_billing.sql) which company a
// Checkout session was made for. It returns that company's ID and nothing else.
// The caller then goes through forTenant() like everything else.
//
// The session ID must be one Stripe gave us in a request whose signature was
// checked (src/billing/webhook.ts), never one a browser or a model sent.

import { TENANT_ID } from "../tenant/names";
import { withDb } from "./client";
import { SHARED_DATABASE } from "./databases";
import { databaseFor } from "./router";

export async function companyForCheckout(sessionId: string): Promise<string | null> {
  const { rows } = await withDb(databaseFor({ database: SHARED_DATABASE }), (db) =>
    db.query<{ org_id: string | null }>("SELECT billing_company_for_checkout($1) AS org_id", [sessionId]),
  );
  const orgId = rows[0]?.org_id ?? null;
  return orgId !== null && TENANT_ID.test(orgId) ? orgId : null;
}
