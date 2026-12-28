// Each company's own reorder rules, in Neon under row-level security (migration
// 0009). Read every time, with no cache: it is one small row.

import { forTenant } from "../db/tenant";
import type { TenantContext } from "./context";

export const MAX_RULES = 10;
export const MAX_RULE = 200;

export async function getReorderRules(ctx: Pick<TenantContext, "orgId">): Promise<string[]> {
  return forTenant(ctx, async (db) => {
    const { rows } = await db.query<{ rules: string[] }>(`SELECT rules FROM reorder_rules WHERE org_id = $1`, [ctx.orgId]);
    return rows[0]?.rules ?? [];
  });
}

// Replaces them all, so what is stored is always the list a manager confirmed.
export async function saveReorderRules(ctx: Pick<TenantContext, "orgId" | "userId">, rules: string[]): Promise<void> {
  await forTenant(
    ctx,
    (db) =>
      db.query(
        `INSERT INTO reorder_rules (org_id, rules, updated_by) VALUES ($1, $2::text[], $3)
         ON CONFLICT (org_id) DO UPDATE SET rules = excluded.rules, updated_by = excluded.updated_by, updated_at = now()`,
        [ctx.orgId, rules, ctx.userId],
      ),
    { write: true },
  );
}
