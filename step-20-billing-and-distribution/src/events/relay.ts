// The relay: the outbox's safety net, run by a Cron Trigger once an hour
// (cloudflare.config.ts). It finds events that committed but were never
// published (the queue send after the commit failed, or the consumer never
// finished), and sends them to the events queue again. It also deletes
// events older than 30 days.
//
// It acts for no person, so it runs under its own service identity,
// "service:events-relay", in every log line (book lesson 20.14), with the
// least it needs: it reads the outbox's unpublished rows and deletes old
// ones, company by company, through forTenant, so row-level security still
// holds. It never delivers anything itself: the consumer does, and re-checks
// who is a member right then.
//
// Why once an hour, not every minute: each run opens every company's database.
// A Neon compute sleeps after 5 idle minutes, and a free project has limited
// compute hours; a run every minute would keep it awake all the time. An
// hour is a fair wait for the rare event whose send failed, because
// events/poll and list_recent_events read the outbox directly and never wait
// for it.

import { forTenant } from "../db/tenant";
import { SHARED_DATABASE } from "../db/databases";
import { TENANT_ID } from "../tenant/names";
import { errorForLog } from "../security/log";
import type { EventMessage } from "./outbox";
import { withSpan } from "../observability/spans";

export const RELAY_IDENTITY = "service:events-relay";
// Old enough that its own publish has surely had its chance.
const STALE_SQL = `
SELECT event_id::text AS event_id, actor_user_id, request_id
  FROM event_outbox
 WHERE org_id = $1 AND published_at IS NULL AND created_at < now() - interval '1 minute'
 ORDER BY created_at
 LIMIT 100`;
const PRUNE_SQL = "DELETE FROM event_outbox WHERE org_id = $1 AND created_at < now() - interval '30 days'";

const COMPANIES_SQL = `
SELECT o.id AS org_id, t.database_binding AS database
  FROM organization AS o LEFT JOIN tenants AS t ON t.org_id = o.id`;

export async function relayUnpublished(env: Env): Promise<{ companies: number; resent: number; deleted: number }> {
  const companies = await env.AUTH_DB.prepare(COMPANIES_SQL).all<{ org_id: string; database: string | null }>();
  let resent = 0;
  let deleted = 0;
  for (const { org_id: orgId, database } of companies.results) {
    if (!TENANT_ID.test(orgId)) continue;
    try {
      const company = { orgId, database: database ?? SHARED_DATABASE };
      const { stale, pruned } = await forTenant(
        company,
        async (db) => ({
          stale: (await db.query<{ event_id: string; actor_user_id: string; request_id: string }>(STALE_SQL, [orgId])).rows,
          pruned: (await db.query(PRUNE_SQL, [orgId])).rowCount ?? 0,
        }),
        { write: true },
      );
      deleted += pruned;
      if (stale.length === 0) continue;
      // The original envelope, from the row: the event still belongs to the
      // company and the action that caused it.
      const messages = stale.map((row) => ({
        body: {
          v: 1,
          tenant: { orgId, userId: row.actor_user_id, requestId: row.request_id },
          eventId: row.event_id,
        } satisfies EventMessage,
      }));
      const about = { "messaging.destination.name": "events", "messaging.batch.message_count": messages.length, "stockroom.org_id": orgId };
      await withSpan("queue.send", about, () => env.EVENT_QUEUE.sendBatch(messages));
      resent += messages.length;
    } catch (error) {
      // One company's database being down mustn't stop the others.
      console.error({ event: "events.relay_failed", actor: RELAY_IDENTITY, orgId, ...errorForLog(error) });
    }
  }
  console.log({ event: "events.relay", actor: RELAY_IDENTITY, companies: companies.results.length, resent, deleted });
  return { companies: companies.results.length, resent, deleted };
}
