-- 0019: PLAN LIMITS (step 20, instruction 4)

-- A call refused because the company's plan has nothing left is its own kind of
-- ending in the audit log, so an admin can see how often it happens.
ALTER TABLE audit_log DROP CONSTRAINT audit_log_outcome_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_outcome_check
  CHECK (outcome IN ('ok', 'error', 'refused', 'confirmation_needed', 'input_required', 'rate_limited', 'plan_limit'));
COMMENT ON COLUMN audit_log.outcome IS 'ok, error, refused (role or rule), confirmation_needed, input_required (a form or link was shown), rate_limited, plan_limit (the plan''s monthly limit).';

-- 'requested': an admin asked to upgrade in the chat and was given a link to
-- our own page. The row ties the link to that person: only they can use it.
-- It is not a checkout yet, so it doesn't count as the company's open one
-- (checkout_sessions_one_open, migration 0018).
ALTER TABLE checkout_sessions DROP CONSTRAINT checkout_sessions_status_check;
ALTER TABLE checkout_sessions ADD CONSTRAINT checkout_sessions_status_check
  CHECK (status IN ('requested', 'starting', 'open', 'completed', 'expired'));
ALTER TABLE checkout_sessions DROP CONSTRAINT checkout_sessions_check;
ALTER TABLE checkout_sessions ADD CONSTRAINT checkout_sessions_check
  CHECK (status IN ('requested', 'starting', 'expired') OR session_id IS NOT NULL);
