-- 0016: THE EVENT OUTBOX: every event the server sends, recorded with its cause
--
-- The transactional outbox pattern. An event is written here in the SAME
-- transaction as the change that caused it (an order saved, the month's
-- sales reaching the target). So:
--   - an order that rolls back takes its events with it: nothing is announced;
--   - an order that commits always has its events, even if sending them to
--     the queue fails a moment later: the relay finds the unpublished rows
--     and sends them again (src/events/relay.ts).
-- The queue consumer then delivers each event to webhooks and sets
-- published_at. events/poll and list_recent_events read this table directly,
-- so they never depend on the queue at all.
--
-- Two keys stop one happening becoming two events:
--   event_id                  the ID every client sees, to drop a copy it got twice
--   (org_id, name, dedupe_key) one row per happening: an order number for
--                              order.created, "<month>:<target>" for
--                              sales.threshold_reached (src/events/definitions.ts).
--                              The insert uses ON CONFLICT DO NOTHING.
--
-- seq orders the events for poll cursors. It comes from one identity
-- sequence, so it rises across all companies; row-level security means a
-- company only ever sees its own rows, and a cursor is only a position.
--
-- data is the payload clients receive, already checked against its Zod schema.
-- The envelope (org_id, actor_user_id, request_id) stays here and on the
-- queue: it never goes into the payload.
--
-- The same row-level security as every other company table (0007, 0012, 0014).

CREATE TABLE event_outbox (
  org_id        tenant_id   NOT NULL,
  seq           bigint      GENERATED ALWAYS AS IDENTITY,
  event_id      uuid        NOT NULL DEFAULT gen_random_uuid(),
  name          text        NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  dedupe_key    text        NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 100),
  data          jsonb       NOT NULL CHECK (jsonb_typeof(data) = 'object' AND pg_column_size(data) <= 4096),
  actor_user_id text        NOT NULL CHECK (length(actor_user_id) BETWEEN 1 AND 64),
  request_id    text        NOT NULL CHECK (length(request_id) BETWEEN 1 AND 128),
  created_at    timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz,
  PRIMARY KEY (org_id, seq),
  UNIQUE (org_id, event_id),
  UNIQUE (org_id, name, dedupe_key)
);

-- events/poll and list_recent_events: a company's events of one name, after a cursor.
CREATE INDEX event_outbox_by_name ON event_outbox (org_id, name, seq);
-- The relay: a company's events still waiting to be published.
CREATE INDEX event_outbox_unpublished ON event_outbox (org_id, created_at) WHERE published_at IS NULL;

COMMENT ON TABLE event_outbox IS 'Every event the server sends (order.created, sales.threshold_reached), written in the same transaction as its cause, then published through the events queue.';
COMMENT ON COLUMN event_outbox.dedupe_key IS 'One row per happening: the order number, or <month>:<target> for a crossed monthly target.';
COMMENT ON COLUMN event_outbox.actor_user_id IS 'Whose action caused it (the tenant envelope''s userId). Never sent to clients.';
COMMENT ON COLUMN event_outbox.published_at IS 'When the queue consumer finished delivering it to webhooks. NULL: the relay sends it again.';

ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON event_outbox FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Least privilege: the tools add events, the consumer marks them published,
-- and the relay deletes those older than 30 days. Nothing else changes a row.
GRANT SELECT, INSERT, DELETE ON event_outbox TO stockroom_app;
GRANT UPDATE (published_at) ON event_outbox TO stockroom_app;
