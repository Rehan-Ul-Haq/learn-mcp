// The tenant router: the one place that turns a company into its database.
//   shared tier      the shared database, with row-level security between companies
//   enterprise tier  the company's own Neon database, through its own Hyperdrive
// Only forTenant() (tenant.ts) calls it, so no tool knows which one it uses.

import { env } from "cloudflare:workers";
import type { TenantContext } from "../tenant/context";
import { DatabaseError } from "./client";
import { isDatabase } from "./databases";

export function databaseFor(ctx: Pick<TenantContext, "database">): Hyperdrive {
  // Only names on our own list, so a wrong value in the tenants table can't
  // reach any other binding. It never falls back to the shared database: that
  // could save an enterprise company's orders in the wrong place.
  if (!isDatabase(ctx.database)) {
    console.error({ event: "tenant.unknown_database", database: ctx.database });
    throw new DatabaseError("Your company's database isn't set up correctly. Contact Stockroom support.", undefined);
  }
  return env[ctx.database];
}
