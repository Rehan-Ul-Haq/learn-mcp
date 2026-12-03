-- 0006: THE CONNECTOR ROLE: what the Worker connects as
--
-- Until now the Worker connected as neondb_owner. That role owns every table,
-- can change the schema, and (as a member of neon_superuser) has BYPASSRLS,
-- so it would skip the row-level security step 6 adds. One bug, or one leaked
-- connection string, could do anything to any company's data.
--
-- From now on there are two roles, each with one job:
--   neondb_owner   runs migrations and the seed script, from your computer.
--                  Its connection string never reaches the Worker in production.
--   stockroom_app  the connector: the only role the Worker (through Hyperdrive)
--                  connects as. It can read the business tables and insert
--                  orders, and nothing else. It can't change the schema, owns
--                  nothing, and has NOBYPASSRLS, so policies always apply to it.
--
-- Why SQL and not the Neon console: a role made in the console (or Neon's API
-- or CLI) is added to neon_superuser, which has BYPASSRLS and can read and
-- write every table. A role made with CREATE ROLE gets only what we GRANT it.
--
-- No password here, because this file is committed. The role is created
-- NOLOGIN; `npm run db:connector-password` gives it LOGIN and a random
-- password, once per branch. Roles belong to a Neon branch, so running this
-- migration on each branch creates the role there.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN;
  END IF;
END $$;

-- Spelled out even where they are the defaults, so the role's limits are
-- visible here and re-applied if someone changed them by hand. (SUPERUSER
-- and REPLICATION aren't listed: a new role never has them, and Postgres
-- lets only a superuser mention them at all, which neondb_owner isn't.)
ALTER ROLE stockroom_app NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;

-- Settings every session of this role starts with. They are set on the role,
-- not with SET after connecting, because Hyperdrive pools connections in
-- transaction mode: a session-wide SET would stay on a shared connection and
-- carry over into other requests. A role default is the same on every
-- connection of the role, so pooling can't mix them up.
--   statement_timeout: Postgres cancels any one statement after 5 seconds, so
--     a slow query fails clearly instead of hanging the conversation.
--   idle_in_transaction_session_timeout: if a Worker dies between BEGIN and
--     COMMIT, Postgres ends that transaction instead of holding its locks.
ALTER ROLE stockroom_app SET statement_timeout = '5s';
ALTER ROLE stockroom_app SET idle_in_transaction_session_timeout = '10s';

-- Reach the two schemas (USAGE lets it name objects in them; it does NOT let
-- it create anything there).
GRANT USAGE ON SCHEMA public, staging TO stockroom_app;

-- Read the business tables the tools use. staging.flat_sales is read by
-- compare_designs; the other staging tables (the 1NF and 2NF steps) aren't
-- used by any tool, so the connector can't read them at all.
GRANT SELECT ON customers, categories, products, orders, order_items TO stockroom_app;
GRANT SELECT ON staging.flat_sales TO stockroom_app;

-- Write only what a tool writes: create_order adds an order and its lines.
-- No UPDATE or DELETE (no tool changes or removes rows yet), no TRUNCATE
-- (which row-level security doesn't cover), and nothing on
-- schema_migrations, so the connector can't fake or erase the migration record.
GRANT INSERT ON orders, order_items TO stockroom_app;
