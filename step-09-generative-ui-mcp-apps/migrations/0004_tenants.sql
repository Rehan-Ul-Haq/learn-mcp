-- Migration number: 0004 	 2026-12-03
--
-- Where each company's business data lives. Written by hand (it isn't one of
-- Better Auth's tables). It is part of the company directory, next to
-- organization and member, so the one query that checks a person's membership
-- on every request also finds their company's database
-- (src/tenant/context.ts). It holds no business data.
--
-- A company with no row is on the shared tier, because companies are created
-- automatically at sign-up. So an enterprise company needs its row BEFORE its
-- staff connect.
CREATE TABLE tenants (
  org_id           TEXT NOT NULL PRIMARY KEY REFERENCES organization (id) ON DELETE CASCADE,
  tier             TEXT NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  -- The name of a Hyperdrive binding in cloudflare.config.ts, never a connection string.
  database_binding TEXT NOT NULL,
  -- Shared companies use the shared database, and enterprise companies never do.
  CHECK ((tier = 'shared') = (database_binding = 'HYPERDRIVE'))
);

-- A dedicated database belongs to one company only.
CREATE UNIQUE INDEX tenants_dedicated_database ON tenants (database_binding) WHERE tier = 'enterprise';
