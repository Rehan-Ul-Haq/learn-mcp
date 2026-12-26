-- Step 16, instruction 6 (SECURITY.md R11): an audit log of who did what.
--
-- One row per tool call, and per webhook subscribe or unsubscribe and task
-- update or cancel, written by the Worker after it has answered. It records
-- who (a user ID, or a service identity), through which AI app, what, when,
-- how it ended and how long it took. It never records a name, an email, an
-- argument's value or a secret: the arguments are kept only as a SHA-256
-- digest, which proves which exact call was made to anyone who has the
-- arguments, and tells nothing to anyone who hasn't.
--
-- History can't be rewritten by the server: the Worker's role may insert and
-- read rows, under row-level security like every business table, and has no
-- UPDATE or DELETE on this table at all.

CREATE TABLE audit_log (
  org_id           tenant_id   NOT NULL,
  audit_id         bigint      GENERATED ALWAYS AS IDENTITY,
  at               timestamptz NOT NULL DEFAULT now(),
  actor            text        NOT NULL CHECK (length(actor) BETWEEN 1 AND 64),
  client_id        text        CHECK (length(client_id) <= 300),
  action           text        NOT NULL CHECK (action ~ '^[a-z_/]{1,64}$'),
  outcome          text        NOT NULL CHECK (outcome IN ('ok', 'error', 'refused', 'confirmation_needed', 'input_required', 'rate_limited')),
  duration_ms      integer     CHECK (duration_ms >= 0),
  arguments_digest text        CHECK (arguments_digest ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (org_id, audit_id)
);

CREATE INDEX audit_log_by_time ON audit_log (org_id, at DESC);

COMMENT ON TABLE audit_log IS 'Who did what: one row per tool call (and webhook and task method), with no names, emails, argument values or secrets.';
COMMENT ON COLUMN audit_log.actor IS 'The user ID from the verified token, or a service identity such as service:events-relay.';
COMMENT ON COLUMN audit_log.client_id IS 'The AI app the user connected (its CIMD URL or registered client ID).';
COMMENT ON COLUMN audit_log.outcome IS 'ok, error, refused (role or rule), confirmation_needed, input_required (a form was shown), rate_limited.';
COMMENT ON COLUMN audit_log.arguments_digest IS 'SHA-256 of the arguments as canonical JSON, without any confirmation token. Never the values.';

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Insert and read only: no UPDATE, no DELETE, so history stays as written.
GRANT SELECT, INSERT ON audit_log TO stockroom_app;
