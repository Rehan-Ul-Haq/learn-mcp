// Each company's settings: stored in Neon under row-level security (migration
// 0008), with a copy in Workers KV so most reads don't open a database.

import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import type { TenantContext } from "./context";
import { tenantKey } from "./names";

export const settingsShape = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  fiscal_year_start_month: z.number().int().min(1).max(12),
  sales_threshold: z.number().min(0).max(9_999_999_999),
});
export type CompanySettings = z.infer<typeof settingsShape>;

// What a company has until an admin changes something. Pakistan's financial
// year starts in July. The update below inserts the same values.
export const DEFAULT_SETTINGS: CompanySettings = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 0 };

// KV can keep showing an old value in other locations for a minute or so after
// it is cleared. This limits the worst case, such as a failed clear.
const CACHE_SECONDS = 300;

const COLUMNS = "currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold";

export async function getSettings(ctx: TenantContext): Promise<CompanySettings> {
  const key = tenantKey(ctx, "settings");
  // Checked, not trusted: an entry from an older version of this code is ignored.
  const cached = settingsShape.safeParse(await env.SETTINGS.get(key, "json"));
  if (cached.success) return cached.data;

  const settings = await forTenant(ctx, async (db) => {
    const { rows } = await db.query<CompanySettings>(`SELECT ${COLUMNS} FROM company_settings WHERE org_id = $1`, [ctx.orgId]);
    return rows[0] ?? DEFAULT_SETTINGS;
  });
  await env.SETTINGS.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
  return settings;
}

// Changes only the settings given. The caller checks the role first.
export async function updateSettings(ctx: TenantContext, changes: Partial<CompanySettings>): Promise<CompanySettings> {
  const settings = await forTenant(
    ctx,
    async (db) => {
      const { rows } = await db.query<CompanySettings>(
        `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold)
         VALUES ($1, coalesce($2::text, $5), coalesce($3::int, $6), coalesce($4::numeric, $7))
         ON CONFLICT (org_id) DO UPDATE
            SET currency                = coalesce($2::text, company_settings.currency),
                fiscal_year_start_month = coalesce($3::int, company_settings.fiscal_year_start_month),
                sales_threshold         = coalesce($4::numeric, company_settings.sales_threshold),
                updated_at              = now()
         RETURNING ${COLUMNS}`,
        [
          ctx.orgId,
          changes.currency ?? null,
          changes.fiscal_year_start_month ?? null,
          changes.sales_threshold ?? null,
          DEFAULT_SETTINGS.currency,
          DEFAULT_SETTINGS.fiscal_year_start_month,
          DEFAULT_SETTINGS.sales_threshold,
        ],
      );
      return rows[0];
    },
    { write: true },
  );
  // After the commit, so a reader can't refill the cache from the old row. The
  // change is already saved, so a failed clear only means waiting for expiry.
  await env.SETTINGS.delete(tenantKey(ctx, "settings")).catch(() => console.warn({ event: "settings.cache_clear_failed", orgId: ctx.orgId }));
  return settings;
}
