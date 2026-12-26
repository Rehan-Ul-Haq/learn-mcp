// Each company's playbook: its monthly target, product terms and sign-off
// steps. Stored in Neon under row-level security (migration 0011), with a
// copy in Workers KV so listing skills doesn't open a database every time.
// The company-playbook skill (src/skills/playbook.ts) is rendered from it.

import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import type { TenantContext } from "./context";
import { tenantKey } from "./names";

export const MAX_TERMS = 600;
export const MAX_STEPS = 5;
export const MAX_STEP = 160;

export const playbookShape = z.object({
  monthly_target: z.number().min(0).max(9_999_999_999),
  product_terms: z.string().trim().max(MAX_TERMS),
  signoff_steps: z.array(z.string().trim().min(1).max(MAX_STEP)).max(MAX_STEPS),
});
export type Playbook = z.infer<typeof playbookShape>;

// An admin's text becomes one plain line: control characters (newlines, tabs,
// escapes) and invisible format characters (zero-width spaces, right-to-left
// overrides) turn into spaces. Then nothing an admin types can start a new
// line in the skill, so it can't close the quoted block or fake a heading.
export function plainText(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim();
}

// KV can keep showing an old value in other locations for a minute or so after
// it is cleared, the same as the settings cache.
const CACHE_SECONDS = 300;
// What KV holds: the playbook, or null for "this company has none yet", so a
// company without one doesn't open the database on every request either.
const cachedShape = z.object({ playbook: playbookShape.nullable() });

const COLUMNS = "monthly_target::float8 AS monthly_target, product_terms, signoff_steps";

export async function getPlaybook(ctx: TenantContext): Promise<Playbook | null> {
  const key = tenantKey(ctx, "playbook");
  // Checked, not trusted: an entry from an older version of this code is ignored.
  const cached = cachedShape.safeParse(await env.SETTINGS.get(key, "json"));
  if (cached.success) return cached.data.playbook;

  const playbook = await forTenant(ctx, async (db) => {
    const { rows } = await db.query<Playbook>(`SELECT ${COLUMNS} FROM company_playbook WHERE org_id = $1`, [ctx.orgId]);
    return rows[0] ?? null;
  });
  await env.SETTINGS.put(key, JSON.stringify({ playbook }), { expirationTtl: CACHE_SECONDS });
  return playbook;
}

// Replaces the whole playbook. The caller checks the role first.
export async function updatePlaybook(ctx: TenantContext, input: Playbook): Promise<Playbook> {
  const clean: Playbook = {
    monthly_target: input.monthly_target,
    product_terms: plainText(input.product_terms),
    signoff_steps: input.signoff_steps.map(plainText).filter((step) => step.length > 0),
  };
  const playbook = await forTenant(
    ctx,
    async (db) => {
      const { rows } = await db.query<Playbook>(
        `INSERT INTO company_playbook (org_id, monthly_target, product_terms, signoff_steps, updated_by)
         VALUES ($1, $2, $3, $4::text[], $5)
         ON CONFLICT (org_id) DO UPDATE
            SET monthly_target = EXCLUDED.monthly_target,
                product_terms  = EXCLUDED.product_terms,
                signoff_steps  = EXCLUDED.signoff_steps,
                updated_by     = EXCLUDED.updated_by,
                updated_at     = now()
         RETURNING ${COLUMNS}`,
        [ctx.orgId, clean.monthly_target, clean.product_terms, clean.signoff_steps, ctx.userId],
      );
      return rows[0];
    },
    { write: true },
  );
  // After the commit, so a reader can't refill the cache from the old row.
  await env.SETTINGS.delete(tenantKey(ctx, "playbook")).catch(() => console.warn({ event: "playbook.cache_clear_failed", orgId: ctx.orgId }));
  return playbook;
}
