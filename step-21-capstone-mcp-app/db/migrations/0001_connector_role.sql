-- 0001: TWO ROLES, AND WHAT A COMPANY ID LOOKS LIKE
--
-- The first migration of Stockroom Inventory. No tables yet: this is what every
-- table after it relies on to keep one company's rows away from another's.
--
--   neondb_owner   runs the migrations, from your computer. It has BYPASSRLS
--                  (it belongs to neon_superuser), so it would skip row-level
--                  security. Its connection string never reaches the Worker.
--   stockroom_app  the connector: the only role the Worker (through Hyperdrive)
--                  connects as. It owns nothing, can't change the schema and has
--                  NOBYPASSRLS, so the policies always apply to it. Each later
--                  migration grants it exactly what the tools need.
--
-- Why SQL and not the Neon console: a role made in the console joins
-- neon_superuser, which has BYPASSRLS. A role made with CREATE ROLE gets only
-- what we GRANT it.
--
-- No password here, because this file is committed. The role is created
-- NOLOGIN; `npm run db:connector-password` gives it LOGIN and a random
-- password, once per branch.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN;
  END IF;
END $$;

-- Spelled out even where they are the defaults, so the role's limits are
-- visible here. (SUPERUSER and REPLICATION aren't listed: a new role never has
-- them, and only a superuser may mention them, which neondb_owner isn't.)
ALTER ROLE stockroom_app NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;

-- Settings every session of this role starts with. They are set on the role,
-- not with SET after connecting, because Hyperdrive pools connections: a
-- session-wide SET would stay on a shared connection and reach other requests.
--   statement_timeout: Postgres cancels any one statement after 5 seconds.
--   idle_in_transaction_session_timeout: if a Worker dies between BEGIN and
--     COMMIT, Postgres ends that transaction instead of holding its locks.
ALTER ROLE stockroom_app SET statement_timeout = '5s';
ALTER ROLE stockroom_app SET idle_in_transaction_session_timeout = '10s';

-- Lets it name objects in the schema, not create any there.
GRANT USAGE ON SCHEMA public TO stockroom_app;

-- Every org_id column uses this type, so the rule for a company ID is written
-- once: letters, digits, '_' or '-', as Better Auth makes them.
CREATE DOMAIN tenant_id AS text
  CHECK (VALUE ~ '^[A-Za-z0-9_-]{1,64}$');
COMMENT ON DOMAIN tenant_id IS 'A company''s ID, from the verified access token.';

-- What row-level security doesn't cover (book lesson 19.10):

-- TRUNCATE ignores policies and empties a table for every company at once. The
-- connector is never given it; the owner has it by owning the tables, so it
-- gives it up, for the tables there are and for every one it creates later.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM neondb_owner;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner REVOKE TRUNCATE ON TABLES FROM neondb_owner;

-- A SECURITY DEFINER function runs as its owner, so the connector calling one
-- would skip the policies. Postgres lets everyone execute a new function by
-- default; without that default, a migration has to grant it on purpose.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
