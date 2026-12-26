// forTenant: the ONE way a tool reaches the sales data (book lesson 19.9).
//
//   const rows = await forTenant(ctx, async (db) => { ...queries... });
//
// It connects to the company's database (router.ts decides which), opens a
// transaction, tells Postgres which company this transaction acts
// for, runs the tool's queries, and commits:
//
//   BEGIN READ ONLY                                  (or READ WRITE for create_order)
//   SELECT set_config('app.tenant_id', $1, true)     $1 = the company from the token
//   ...the tool's queries...
//   COMMIT
//
// Row-level security (db/migrations/0007) then shows and accepts only that
// company's rows, whatever the queries say.
//
// Three details carry the whole guarantee:
//   - The company comes only from the verified token (ctx.orgId, built
//     by src/tenant/context.ts). No tool argument, header or model text can
//     set it.
//   - It travels as a parameter ($1), never pasted into the SQL text, so no
//     company ID can change what the statement does.
//   - The third argument, true, makes the setting LOCAL to this transaction.
//     Hyperdrive hands this Neon connection to another request after COMMIT;
//     a setting made with false (or with SET) would still be there, and the
//     next request on that connection would act as this company. With true,
//     it is gone at COMMIT or ROLLBACK, so a query run outside forTenant
//     sees no company and no rows: it fails closed.

import type { Client } from "pg";
import { withSpan } from "../observability/spans";
import type { TenantContext } from "../tenant/context";
import { TENANT_ID } from "../tenant/names";
import { withDb } from "./client";
import { databaseFor } from "./router";

export interface TenantOptions {
  // Only the tools that save something write (create_order,
  // update_company_settings, add_policy_document). Every other tool runs
  // READ ONLY, so even a bug in one of them can't change data.
  write?: boolean;
}

export async function forTenant<T>(
  ctx: Pick<TenantContext, "orgId" | "database">,
  work: (db: Client) => Promise<T>,
  { write = false }: TenantOptions = {},
): Promise<T> {
  // Checked here too, so a malformed company ID never reaches a query at all.
  if (!TENANT_ID.test(ctx.orgId)) {
    // Not a value to log or show: it came from a token that passed every
    // check, so this would be a bug in our own code.
    throw new Error("forTenant: the company ID is malformed");
  }

  // Step 17: which company and database, and whether it could write.
  const about = {
    "db.system.name": "postgresql",
    "stockroom.org_id": ctx.orgId,
    "stockroom.database": ctx.database,
    "stockroom.access": write ? "read write" : "read only",
  };
  return withSpan("db.transaction", about, () =>
    withDb(databaseFor(ctx), async (db) => {
      await db.query(write ? "BEGIN READ WRITE" : "BEGIN READ ONLY");
      try {
        await db.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
        const result = await work(db);
        await db.query("COMMIT");
        return result;
      } catch (error) {
        // Everything the tool wrote in this transaction is undone, so an order
        // is never saved without all its lines. If the connection itself broke,
        // ROLLBACK fails too; Postgres discards the transaction anyway.
        await db.query("ROLLBACK").catch(() => {});
        throw error;
      }
    }),
  );
}
