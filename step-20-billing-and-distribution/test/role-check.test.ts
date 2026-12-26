// The role check (book lessons 19.10 and 19.12): the database is set up so
// that row-level security can't be skipped. It reads only Postgres's own
// catalog, as the owner of your step-20-dev branch, and changes nothing.
//
// It checks the tables it FINDS, not a list typed here: a new table with an
// org_id and no policy, or a new view, function or role that could skip the
// policies, fails this test the day it is added.

import { describe, expect, it } from "vitest";
import { withOwnerDb } from "./helpers/db";

const CONNECTOR = "stockroom_app";
const OWNER = "neondb_owner";
// Neon's own system roles (cloud_admin and neon_service) and the owner may
// log in and bypass row-level security. Nobody else may: a role made in the
// Neon console joins neon_superuser and would be one more way around the
// policies, like the stockroom_reader role step 6 found and deleted.
const ALLOWED_BYPASS_LOGINS = ["cloud_admin", "neon_service", OWNER];
// Postgres stores a policy's expression as it re-prints it, e.g.
//   ((org_id)::text = current_setting('app.tenant_id'::text, true))
// normalize() removes the casts, brackets and spaces it adds, so policies are
// compared by their rule, not their spelling.
function normalize(expression: string | null): string | null {
  return expression === null ? null : expression.replaceAll("::text", "").replace(/[()\s]/g, "");
}
// The rule every tenant table's policy must have, in USING and WITH CHECK.
const TENANT_RULE = normalize("org_id = current_setting('app.tenant_id', true)");

function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return withOwnerDb(async (db) => (await db.query(sql, params)).rows as T[]);
}

describe("the connector role can't get around row-level security", () => {
  it("has no attribute or membership that skips the policies", async () => {
    const [role] = await query<Record<string, unknown>>(
      `SELECT rolsuper AS super, rolbypassrls AS bypass_rls, rolcreaterole AS create_role, rolcreatedb AS create_db,
              rolreplication AS replication,
              (SELECT count(*)::int FROM pg_auth_members WHERE member = r.oid) AS member_of,
              (SELECT count(*)::int FROM pg_class WHERE relowner = r.oid) AS owns,
              has_database_privilege(r.oid, current_database(), 'CREATE') AS create_schema
         FROM pg_roles AS r WHERE rolname = $1`,
      [CONNECTOR],
    );
    expect(role).toEqual({
      super: false,
      bypass_rls: false,
      create_role: false,
      create_db: false,
      replication: false,
      member_of: 0, // not neon_superuser, not the owner, nothing
      owns: 0, // owning a table would let it change the table and its policies
      create_schema: false,
    });
  });

  it("is the only role besides Neon's own and the owner that can log in, and those are the only ones that bypass", async () => {
    const bypassing = await query<{ rolname: string }>(
      "SELECT rolname FROM pg_roles WHERE rolcanlogin AND (rolbypassrls OR rolsuper) ORDER BY rolname",
    );
    expect(bypassing.map((r) => r.rolname).sort()).toEqual([...ALLOWED_BYPASS_LOGINS].sort());
  });
});

describe("every table with an org_id is protected", () => {
  const tenantTables = () =>
    query<{ t: string; rls: boolean; forced: boolean }>(
      `SELECT format('%I.%I', n.nspname, c.relname) AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
         FROM pg_class AS c
         JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND EXISTS (SELECT 1 FROM pg_attribute AS a
                       WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
        ORDER BY 1`,
    );

  it("finds the twenty-two tables the migrations created", async () => {
    expect((await tenantTables()).map((r) => r.t)).toEqual([
      "public.audit_log", // step 16
      "public.categories",
      "public.checkout_sessions", // step 20
      "public.company_plans", // step 20
      "public.company_playbook",
      "public.company_settings",
      "public.customers",
      "public.event_outbox",
      "public.order_import_rows",
      "public.order_imports",
      "public.order_items",
      "public.orders",
      "public.policy_documents",
      "public.policy_passages",
      "public.products",
      "public.sales_reports",
      "public.stripe_events", // step 20
      "staging.flat_sales",
      "staging.order_lines_2nf",
      "staging.orders_2nf",
      "staging.products_2nf",
      "staging.sales_1nf",
    ]);
  });

  it("has row-level security enabled AND forced on each one", async () => {
    for (const table of await tenantTables()) {
      expect({ table: table.t, rls: table.rls, forced: table.forced }).toEqual({ table: table.t, rls: true, forced: true });
    }
  });

  it("has exactly one policy on each, for the connector, with the tenant rule in BOTH USING and WITH CHECK", async () => {
    const policies = await query<{ t: string; policies: number; roles: string[]; cmd: string; qual: string; with_check: string | null }>(
      `SELECT format('%I.%I', schemaname, tablename) AS t, count(*) OVER (PARTITION BY schemaname, tablename)::int AS policies,
              roles::text[] AS roles, cmd, qual, with_check
         FROM pg_policies ORDER BY 1`,
    );
    const tables = (await tenantTables()).map((r) => r.t);
    expect([...new Set(policies.map((p) => p.t))]).toEqual(tables);
    for (const policy of policies) {
      expect({
        table: policy.t,
        policies: policy.policies,
        roles: policy.roles,
        cmd: policy.cmd,
        using: normalize(policy.qual),
        // Written out, never left to Postgres's default (a policy with no
        // WITH CHECK reuses USING). A missing or weakened WITH CHECK, such as
        // WITH CHECK (true), fails here.
        withCheck: normalize(policy.with_check),
      }).toEqual({ table: policy.t, policies: 1, roles: [CONNECTOR], cmd: "ALL", using: TENANT_RULE, withCheck: TENANT_RULE });
    }
  });

  it("gives the connector nothing on a table without an org_id, except reading the price list", async () => {
    const reachable = await query<{ t: string }>(
      `SELECT format('%I.%I', n.nspname, c.relname) AS t
         FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND NOT EXISTS (SELECT 1 FROM pg_attribute AS a WHERE a.attrelid = c.oid AND a.attname = 'org_id')
          AND (has_table_privilege($1, c.oid, 'SELECT') OR has_table_privilege($1, c.oid, 'INSERT')
               OR has_table_privilege($1, c.oid, 'UPDATE') OR has_table_privilege($1, c.oid, 'DELETE'))`,
      [CONNECTOR],
    );
    // Step 20: plans is the same for every company, so there is no company to
    // keep it from. The connector may read it and nothing else.
    expect(reachable).toEqual([{ t: "public.plans" }]);
    const [mayWrite] = await query<{ any: boolean }>(
      `SELECT has_table_privilege($1, 'public.plans', 'INSERT, UPDATE, DELETE, TRUNCATE')
              OR has_any_column_privilege($1, 'public.plans', 'INSERT, UPDATE') AS any`,
      [CONNECTOR],
    );
    expect(mayWrite.any).toBe(false);
  });
});

describe("the gaps row-level security doesn't cover are closed (lesson 19.10)", () => {
  it("lets neither the connector nor the owner TRUNCATE any table (TRUNCATE ignores policies)", async () => {
    const truncatable = await query<{ role: string; t: string }>(
      `SELECT r.role, format('%I.%I', n.nspname, c.relname) AS t
         FROM pg_class AS c
         JOIN pg_namespace AS n ON n.oid = c.relnamespace
         CROSS JOIN unnest($1::text[]) AS r(role)
        WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'staging')
          AND has_table_privilege(r.role, c.oid, 'TRUNCATE')`,
      [[CONNECTOR, OWNER]],
    );
    expect(truncatable).toEqual([]);
  });

  it("has one SECURITY DEFINER function the connector can run, the webhook's narrow lookup (it runs as its owner, skipping policies)", async () => {
    const definers = await query<{ fn: string; returns: string; config: string[] }>(
      `SELECT p.oid::regprocedure::text AS fn, p.prorettype::regtype::text AS returns, p.proconfig AS config
         FROM pg_proc AS p
        WHERE p.prosecdef AND has_function_privilege($1, p.oid, 'EXECUTE')`,
      [CONNECTOR],
    );
    // Step 20: one Checkout session ID in, one company ID out (a single text,
    // never a row), with a fixed search_path. Any other such function fails here.
    expect(definers).toEqual([{ fn: "billing_company_for_checkout(text)", returns: "text", config: ['search_path=""'] }]);
  });

  it("has no view the connector can read unless it is security_invoker, and no materialized view", async () => {
    const views = await query<{ v: string; kind: string }>(
      `SELECT format('%I.%I', n.nspname, c.relname) AS v, c.relkind::text AS kind
         FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('v', 'm')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND has_table_privilege($1, c.oid, 'SELECT')
          AND (c.relkind = 'm' OR NOT coalesce(c.reloptions::text[] && ARRAY['security_invoker=true', 'security_invoker=on'], false))`,
      [CONNECTOR],
    );
    expect(views).toEqual([]);
  });
});
