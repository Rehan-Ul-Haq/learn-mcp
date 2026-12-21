-- 0007: ROW-LEVEL SECURITY: the database itself keeps each company's rows apart
--
-- Until now, only our own SQL kept companies apart: every query says
-- WHERE org_id = $1. One query that forgets it would show one company
-- another company's orders. From here, Postgres refuses to show or write
-- another company's rows whatever the query says (book lesson 19.8).
--
-- How it works:
--   - Each tool call opens a transaction and sets the company for that
--     transaction only:  SELECT set_config('app.tenant_id', $1, true)
--     with the company from the verified token (src/db/tenant.ts, forTenant).
--   - Every table with an org_id has a policy for the connector role:
--       USING      (org_id = current_setting('app.tenant_id', true))
--                  which rows a query may see, update or delete;
--       WITH CHECK (org_id = current_setting('app.tenant_id', true))
--                  which rows it may insert or update INTO.
--   - It fails closed. With no company set, current_setting(..., true)
--     returns NULL (or '' after an earlier transaction set it), which equals
--     no org_id, so the query sees nothing and can write nothing.
--
-- ENABLE turns the policies on. FORCE applies them to the table's owner too,
-- so connecting as the owner by mistake doesn't silently skip them. (On Neon
-- the owner, neondb_owner, also belongs to neon_superuser, which has
-- BYPASSRLS and skips policies anyway. That is why the Worker never connects
-- as the owner: the connector, stockroom_app, has NOBYPASSRLS.)
--
-- Every table with an org_id gets the policy, including the staging tables
-- no tool reads yet: a table added to a tool later is then already safe.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.customers', 'public.categories', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf',
    'staging.order_lines_2nf'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s FOR ALL TO stockroom_app '
      'USING (org_id = current_setting(''app.tenant_id'', true)) '
      'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END $$;

-- The gaps row-level security doesn't cover (book lesson 19.10):

-- TRUNCATE ignores policies: it empties a table for every company at once.
-- The connector was never given it (0006). The owner has it just by owning
-- the tables, so the owner gives it up too. A migration that really needs
-- TRUNCATE has to grant it back explicitly, in the open.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM neondb_owner;
-- (Default privileges can't be revoked per schema, only for everything the
-- role creates, so these two lines have no IN SCHEMA.)
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner REVOKE TRUNCATE ON TABLES FROM neondb_owner;

-- A SECURITY DEFINER function runs as its owner, so the connector calling one
-- would skip the policies. There are none today. Postgres lets everyone
-- (PUBLIC) execute a new function by default; that default is removed, so a
-- function added later can't be reached by the connector unless a
-- migration grants it on purpose. (Views work the same way, which is why the
-- role check in test/role-check.test.ts refuses any view the connector can
-- read unless it is security_invoker, and any materialized view.)
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
