// The ONE way the server reaches a company's CompanyUsage Durable Object
// (step 20), as user-state-client.ts is for a user's. The name comes only from
// the verified company: the access token's, or, for Stripe's webhook, the one
// our own checkout record gave. No tool argument can choose it, so nobody can
// read or spend another company's allowance.

import { env } from "cloudflare:workers";
import type { TenantContext } from "../tenant/context";
import { companyObjectName } from "../tenant/names";
import type { CompanyUsage } from "./company-usage";

export function companyUsage(ctx: Pick<TenantContext, "orgId">): DurableObjectStub<CompanyUsage> {
  const namespace = env.COMPANY_USAGE as DurableObjectNamespace<CompanyUsage>;
  return namespace.getByName(companyObjectName(ctx));
}
