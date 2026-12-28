// Each company's settings, in Neon under row-level security (migration 0002).
//
// Read from the database every time, with no cache: it is one small row, and an
// out-of-date approval limit could let an order through that should have waited.

import { z } from "zod";
import type { DbClient } from "../db/client";
import { forTenant } from "../db/tenant";
import type { TenantContext } from "./context";

// Whether the runtime knows this time zone. The database can only check its shape.
function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export const settingsShape = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  time_zone: z.string().max(64).refine(isTimeZone, "Use a time zone name such as Asia/Karachi."),
  approval_limit: z.number().min(0).max(9_999_999_999),
});
export type CompanySettings = z.infer<typeof settingsShape>;

// What a company has until a manager changes something. A limit of 0 is the
// safe start: every order waits for a manager until they decide otherwise.
export const DEFAULT_SETTINGS: CompanySettings = { currency: "PKR", time_zone: "Asia/Karachi", approval_limit: 0 };

const COLUMNS = "currency, time_zone, approval_limit::float8 AS approval_limit";

export async function getSettings(ctx: TenantContext): Promise<CompanySettings> {
  return forTenant(ctx, (db) => settingsIn(db, ctx.orgId));
}

// The same, for work that is already inside a transaction: an order checks the
// limit in the transaction that saves it.
export async function settingsIn(db: DbClient, orgId: string): Promise<CompanySettings> {
  const { rows } = await db.query<CompanySettings>(`SELECT ${COLUMNS} FROM company_settings WHERE org_id = $1`, [orgId]);
  return rows[0] ?? DEFAULT_SETTINGS;
}

// Changes only the settings given. The caller checks the role first.
export async function updateSettings(ctx: TenantContext, changes: Partial<CompanySettings>): Promise<CompanySettings> {
  return forTenant(
    ctx,
    async (db) => {
      const { rows } = await db.query<CompanySettings>(
        `INSERT INTO company_settings (org_id, currency, time_zone, approval_limit)
         VALUES ($1, coalesce($2::text, $5), coalesce($3::text, $6), coalesce($4::numeric, $7))
         ON CONFLICT (org_id) DO UPDATE
            SET currency       = coalesce($2::text, company_settings.currency),
                time_zone      = coalesce($3::text, company_settings.time_zone),
                approval_limit = coalesce($4::numeric, company_settings.approval_limit),
                updated_at     = now()
         RETURNING ${COLUMNS}`,
        [
          ctx.orgId,
          changes.currency ?? null,
          changes.time_zone ?? null,
          changes.approval_limit ?? null,
          DEFAULT_SETTINGS.currency,
          DEFAULT_SETTINGS.time_zone,
          DEFAULT_SETTINGS.approval_limit,
        ],
      );
      return rows[0];
    },
    { write: true },
  );
}
