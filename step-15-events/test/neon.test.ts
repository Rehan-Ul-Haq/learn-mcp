// A real connection from the Workers runtime to Neon, the way the deployed
// Worker makes it: through the HYPERDRIVE binding, as the connector role. In
// tests the binding points straight at your step-15-dev branch
// (vitest.config.ts). It only reads, so it never changes your data.

import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { ownerDatabaseUrl, requireConnector } from "./helpers/db";

describe("the Worker connects to Neon", () => {
  it("connects as the connector role, with its 5-second statement timeout", async () => {
    requireConnector();
    const result = await withDb(env.HYPERDRIVE, async (db) => {
      const { rows } = await db.query<{ database: string; role: string; timeout: string; idle: string }>(
        `SELECT current_database() AS database, current_user AS role,
                current_setting('statement_timeout') AS timeout,
                current_setting('idle_in_transaction_session_timeout') AS idle`,
      );
      return rows[0];
    });
    // The timeouts come from the role itself (migration 0006), not from a SET
    // after connecting, so a pooled connection can't carry them anywhere else.
    expect(result).toEqual({ database: "neondb", role: "stockroom_app", timeout: "5s", idle: "10s" });
  });

  it("is a role that can't bypass row-level security, change the schema or own anything", async () => {
    requireConnector();
    const role = await withDb(env.HYPERDRIVE, async (db) => {
      const { rows } = await db.query(
        `SELECT r.rolsuper AS super, r.rolbypassrls AS bypass_rls, r.rolcreaterole AS create_role,
                r.rolcreatedb AS create_db,
                pg_has_role(current_user, 'neon_superuser', 'MEMBER') AS neon_superuser,
                has_schema_privilege('public', 'CREATE') AS create_in_public,
                has_schema_privilege('staging', 'CREATE') AS create_in_staging,
                (SELECT count(*)::int FROM pg_class WHERE relowner = r.oid) AS owns
           FROM pg_roles AS r WHERE r.rolname = current_user`,
      );
      return rows[0];
    });
    expect(role).toEqual({
      super: false,
      bypass_rls: false,
      create_role: false,
      create_db: false,
      neon_superuser: false,
      create_in_public: false,
      create_in_staging: false,
      owns: 0,
    });
  });

  it("is refused by Neon without encryption, so TLS isn't optional", async () => {
    // Hyperdrive makes the encrypted connection to Neon in production; this
    // checks Neon itself refuses a plain one, with the owner's string.
    const url = new URL(ownerDatabaseUrl());
    url.searchParams.delete("sslmode"); // pg reads sslmode from the string over the ssl option
    const plain = new Client({ connectionString: url.toString(), ssl: false, connectionTimeoutMillis: 10_000 });
    plain.on("error", () => {}); // the refusal arrives as the connect() rejection below
    await expect(plain.connect()).rejects.toThrow();
    await plain.end().catch(() => {});
  });

  it("hides the database's own error from the caller, keeping only its code", async () => {
    requireConnector();
    const error = await withDb(env.HYPERDRIVE, (db) => db.query("SELECT * FROM a_table_that_does_not_exist")).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ name: "DatabaseError", code: "42P01" }); // 42P01: undefined table
    expect((error as Error).message).toBe("The sales database couldn't answer that request.");
    expect((error as Error).message).not.toContain("a_table_that_does_not_exist");
  });
});

describe("the connector role has only the rights the tools need", () => {
  const BUSINESS = ["customers", "categories", "products", "orders", "order_items"];

  it("reads the business tables and staging.flat_sales, and writes only orders, their lines, settings and policies", async () => {
    requireConnector();
    const rights = await withDb(env.HYPERDRIVE, async (db) => {
      const { rows } = await db.query<{ table_name: string; can: string }>(
        `SELECT t AS table_name,
                concat_ws(',',
                  CASE WHEN has_table_privilege(t, 'SELECT')   THEN 'select' END,
                  CASE WHEN has_table_privilege(t, 'INSERT')   THEN 'insert' END,
                  CASE WHEN has_table_privilege(t, 'UPDATE')   THEN 'update' END,
                  CASE WHEN has_table_privilege(t, 'DELETE')   THEN 'delete' END,
                  CASE WHEN has_table_privilege(t, 'TRUNCATE') THEN 'truncate' END) AS can
           FROM unnest($1::text[]) AS t`,
        [
          [
            ...BUSINESS,
            "company_settings",
            "company_playbook",
            "order_imports",
            "order_import_rows",
            "sales_reports",
            "policy_documents",
            "policy_passages",
            "staging.flat_sales",
            "staging.sales_1nf",
            "staging.orders_2nf",
            "staging.products_2nf",
            "staging.order_lines_2nf",
            "schema_migrations",
          ],
        ],
      );
      return Object.fromEntries(rows.map((r) => [r.table_name, r.can]));
    });
    expect(rights).toEqual({
      customers: "select",
      categories: "select",
      products: "select",
      orders: "select,insert",
      order_items: "select,insert",
      company_settings: "select,insert,update",
      company_playbook: "select,insert,update",
      // Step 12: an import is added, and only its status changes; a row
      // record, once written, is never changed or deleted.
      order_imports: "select,insert,update",
      order_import_rows: "select,insert",
      // Step 13: a report is added, and only its status and totals change.
      sales_reports: "select,insert,update",
      // Replacing a document deletes it; its passages go with it.
      policy_documents: "select,insert,delete",
      policy_passages: "select,insert",
      "staging.flat_sales": "select",
      // Not used by any tool, so not reachable at all.
      "staging.sales_1nf": "",
      "staging.orders_2nf": "",
      "staging.products_2nf": "",
      "staging.order_lines_2nf": "",
      // The migration record: the connector can't fake or erase it.
      schema_migrations: "",
    });
  });

  it("can't change the schema", async () => {
    requireConnector();
    const code = await withDb(env.HYPERDRIVE, (db) => db.query("ALTER TABLE orders ADD COLUMN sneaky text")).then(
      () => undefined,
      (error: { code?: string }) => error.code,
    );
    expect(code).toBe("42501"); // insufficient_privilege: only the owner may alter a table
  });
});
