-- 0018: BILLING: the plans, who is on which, and what Stripe told us (step 20)
--
-- Billing for EVERY company is kept in the shared database, even for a company
-- whose sales data has a database of its own: it is Stockroom's record about
-- its customer, not the customer's data (src/billing/store.ts). The migrations
-- run on every database, so a dedicated one has these tables too, empty.
--
-- Money never passes through here: no card, no bank detail, only Stripe's IDs.

-- ---- The price list ---------------------------------------------------------
-- The same for every company, so it has no org_id and no row-level security.
-- It is the one such table the connector may read, and it can only read it
-- (test/role-check.test.ts names it as the exception).
CREATE TABLE plans (
  plan_id           text     PRIMARY KEY CHECK (plan_id ~ '^[a-z]{2,20}$'),
  rank              smallint NOT NULL UNIQUE,                       -- a higher plan has a higher rank
  name              text     NOT NULL,
  price_cents       integer  NOT NULL CHECK (price_cents >= 0),     -- US cents a month
  tool_calls        integer  NOT NULL CHECK (tool_calls > 0),       -- the monthly limits, per company
  report_months     integer  NOT NULL CHECK (report_months > 0),
  import_rows       integer  NOT NULL CHECK (import_rows > 0),
  -- The product's ID at Stripe, which we choose (scripts/stripe-setup.ts), so
  -- it is the same in every Stripe account. A plan that costs money has one.
  stripe_product_id text     UNIQUE CHECK (stripe_product_id ~ '^stockroom_[a-z]+$'),
  CHECK ((price_cents = 0) = (stripe_product_id IS NULL))
);

INSERT INTO plans (plan_id, rank, name, price_cents, tool_calls, report_months, import_rows, stripe_product_id) VALUES
  ('free', 0, 'Free',    0,   200,  12,   100, NULL),
  ('pro',  1, 'Pro',  2900,  3000,  60,  2000, 'stockroom_pro'),
  ('team', 2, 'Team', 9900, 15000, 240, 20000, 'stockroom_team');

COMMENT ON TABLE plans IS 'The price list: each plan''s monthly price and limits. The same for every company.';
COMMENT ON COLUMN plans.report_months IS 'Months of sales covered by reports: a 12-month report uses 12.';

GRANT SELECT ON plans TO stockroom_app;

-- ---- Each company's plan ----------------------------------------------------
-- A company with no row is on Free. Only the Stripe webhook changes the plan.
CREATE TABLE company_plans (
  org_id                 tenant_id   PRIMARY KEY,
  plan_id                text        NOT NULL DEFAULT 'free' REFERENCES plans,
  status                 text        CHECK (length(status) <= 40),  -- the subscription's status, in Stripe's words
  stripe_customer_id     text        UNIQUE CHECK (length(stripe_customer_id) <= 255),
  stripe_subscription_id text        UNIQUE CHECK (length(stripe_subscription_id) <= 255),
  cancel_at_period_end   boolean     NOT NULL DEFAULT false,
  current_period_end     timestamptz,
  -- Goes up on every change, so a copy of the plan kept elsewhere can tell
  -- which of two is newer.
  version                integer     NOT NULL DEFAULT 1,
  -- When Stripe created the last event applied. An older one is ignored.
  last_event_at          timestamptz,
  updated_at             timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE company_plans IS 'The plan each company is on, set only by the Stripe webhook. No row means Free.';

-- ---- Checkouts --------------------------------------------------------------
-- Which company each Stripe Checkout session was made for, written by our own
-- server for a signed-in admin. The webhook finds the company here, never in
-- metadata or anything else that came with the request.
CREATE TABLE checkout_sessions (
  org_id      tenant_id   NOT NULL,
  checkout_id uuid        NOT NULL DEFAULT gen_random_uuid(),       -- ours; also Stripe's idempotency key
  user_id     text        NOT NULL CHECK (length(user_id) BETWEEN 1 AND 64),
  plan_id     text        NOT NULL REFERENCES plans,
  session_id  text        UNIQUE CHECK (session_id ~ '^cs_[A-Za-z0-9_]{1,250}$'), -- Stripe's, once it answers
  status      text        NOT NULL DEFAULT 'starting' CHECK (status IN ('starting', 'open', 'completed', 'expired')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  PRIMARY KEY (org_id, checkout_id),
  CHECK (status = 'starting' OR status = 'expired' OR session_id IS NOT NULL)
);

-- One checkout at a time per company, so two admins can't buy two subscriptions.
CREATE UNIQUE INDEX checkout_sessions_one_open ON checkout_sessions (org_id) WHERE status IN ('starting', 'open');

COMMENT ON TABLE checkout_sessions IS 'Which company and admin each Stripe Checkout session was created for.';

-- ---- Stripe's events --------------------------------------------------------
-- Every event handled, once. Written in the same transaction as the change it
-- caused, so an event that failed halfway is not remembered and can be retried.
CREATE TABLE stripe_events (
  org_id      tenant_id   NOT NULL,
  event_id    text        NOT NULL CHECK (length(event_id) BETWEEN 1 AND 255),
  type        text        NOT NULL CHECK (length(type) <= 100),
  created_at  timestamptz NOT NULL,                                 -- when Stripe created it
  outcome     text        NOT NULL CHECK (outcome IN ('applied', 'unchanged', 'older', 'other_subscription')),
  plan_id     text        NOT NULL REFERENCES plans,                -- the company's plan after it
  handled_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id)
);

COMMENT ON TABLE stripe_events IS 'Every Stripe event handled for a company, so each is processed once. Also the history of its plan changes.';

-- ---- Protection: the same rule as every other company table (0007) ----------
ALTER TABLE company_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_plans FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON checkout_sessions FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE stripe_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stripe_events FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Least privilege: nothing is ever deleted, an event is never edited, and a
-- checkout can't be moved to another company, person or plan.
GRANT SELECT, INSERT, UPDATE ON company_plans TO stockroom_app;
GRANT SELECT, INSERT ON checkout_sessions TO stockroom_app;
GRANT UPDATE (session_id, status) ON checkout_sessions TO stockroom_app;
GRANT SELECT, INSERT ON stripe_events TO stockroom_app;

-- ---- The one lookup without a company ---------------------------------------
-- Stripe's webhook has no signed-in user, so no company is set and row-level
-- security hides every row above. This function is the narrow way in: it runs
-- as its owner (SECURITY DEFINER), takes one Checkout session ID, and returns
-- the company's ID and nothing else. The caller then sets that company the
-- normal way (forTenant) before it reads or changes anything.
-- The empty search_path and the full table name stop anyone from making it
-- read a different table of the same name.
CREATE FUNCTION billing_company_for_checkout(checkout_session text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$ SELECT c.org_id::text FROM public.checkout_sessions AS c WHERE c.session_id = checkout_session $$;

REVOKE ALL ON FUNCTION billing_company_for_checkout(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_company_for_checkout(text) TO stockroom_app;
