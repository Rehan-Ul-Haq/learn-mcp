// Applies the numbered SQL files in db/migrations/ to Neon, in order, and
// records each one in the schema_migrations table so it never runs twice.
//
//   npm run db:status               show what has run and what is waiting (changes nothing)
//   npm run db:migrate              run whatever is waiting, on step-19-dev
//   npm run db:migrate:staging      the same, on step-19-staging
//   npm run db:migrate:production   the same, on step-19 (production), after staging
//   npm run db:migrate:all          run it on EVERY tenant database: the shared one and
//                                   each dedicated one (also :all:production, and db:status:all)
//
// It runs on your computer with Node, not in the Worker, and connects as the
// OWNER role (only the owner may change the schema). It reads DATABASE_URL
// from .dev.vars (your step-19-dev branch), or from .dev.vars.production for
// the :production scripts. A value already in your environment wins.
//
// The rules (what counts as a migration, what may run) live in
// scripts/migrations.ts, which the tests check without a database.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";
import { DATABASES, SHARED_DATABASE } from "../src/db/databases.ts";
import { describeDatabaseUrl } from "../src/db/url.ts";
import { type AppliedMigration, type MigrationFile, planMigrations, readMigrationFiles } from "./migrations.ts";
import { ownerUrl } from "./owner-url.ts";

const MIGRATIONS_DIR = join(import.meta.dirname, "..", "db", "migrations");

// Any fixed number will do: while one run holds this lock, a second run (say,
// from another terminal) waits instead of applying the same files at once.
const LOCK_KEY = 2026_0505;

// The runner's own bookkeeping table: one row per migration that has run.
// The version is the primary key, so the same migration can't be recorded
// twice, and the checksum lets the runner notice a file edited after it ran.
const CREATE_SCHEMA_MIGRATIONS = `
  CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version    text        PRIMARY KEY CHECK (version ~ '^[0-9]{4}$'),
    name       text        NOT NULL,
    checksum   text        NOT NULL CHECK (length(checksum) = 64),
    applied_at timestamptz NOT NULL DEFAULT now()
  )`;

async function main(): Promise<void> {
  const [command = "up", scope] = process.argv.slice(2);
  if ((command !== "up" && command !== "status") || (scope !== undefined && scope !== "--all")) {
    throw new Error("Use: npm run db:migrate, db:status, db:migrate:all or db:status:all");
  }

  // Every connection string is checked before anything runs, so a missing one
  // can't leave some databases migrated and others forgotten.
  const targets = DATABASES.filter((name) => scope === "--all" || name === SHARED_DATABASE).map((name) => ({
    name,
    url: ownerUrl(name),
  }));
  if (new Set(targets.map(({ url }) => databaseOf(url))).size < targets.length) {
    throw new Error("Two of the connection strings point at the same database. A dedicated database must be a separate one.");
  }

  const files = await loadMigrationFiles();
  for (const { name, url } of targets) {
    console.log(`${name}: ${describeDatabaseUrl(url)}`);
    try {
      await migrate(url, files, command);
    } catch (error) {
      // Earlier databases keep what they applied. Running it again carries on
      // from here, because applied migrations are skipped.
      throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

// Neon's pooled and direct addresses are the same database.
function databaseOf(url: string): string {
  const { hostname, port, pathname } = new URL(url);
  return `${hostname.replace("-pooler.", ".")}:${port}${pathname}`;
}

async function migrate(connectionString: string, files: MigrationFile[], command: "up" | "status"): Promise<void> {
  const db = new Client({ connectionString, connectionTimeoutMillis: 15_000 });
  await db.connect();
  try {
    await db.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    try {
      // status only looks; it never creates the table.
      if (command === "up") await db.query(CREATE_SCHEMA_MIGRATIONS);
      const applied = await readApplied(db);
      const pending = planMigrations(files, applied);

      if (command === "status") printStatus(applied, pending);
      else await applyAll(db, pending);
    } finally {
      await db.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
    }
  } finally {
    await db.end();
  }
}

async function loadMigrationFiles(): Promise<MigrationFile[]> {
  const names = await readdir(MIGRATIONS_DIR);
  const files = await Promise.all(
    names.map(async (fileName) => ({ fileName, contents: await readFile(join(MIGRATIONS_DIR, fileName), "utf8") })),
  );
  return readMigrationFiles(files);
}

async function readApplied(db: Client): Promise<AppliedMigration[]> {
  // to_regclass() returns null when the table doesn't exist yet, which is
  // the case on a fresh branch before the first `npm run db:migrate`.
  const { rows } = await db.query<{ exists: boolean }>(
    "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists",
  );
  if (!rows[0].exists) return [];

  const result = await db.query<{ version: string; name: string; checksum: string; applied_at: Date }>(
    "SELECT version, name, checksum, applied_at FROM public.schema_migrations ORDER BY version",
  );
  return result.rows.map((row) => ({ ...row, appliedAt: row.applied_at }));
}

// Each migration runs in its own transaction, together with the row that
// records it. If any statement fails, Postgres undoes the whole file, so a
// migration is either fully applied and recorded, or not applied at all.
// (A few statements can't run inside a transaction, such as
// CREATE INDEX CONCURRENTLY. This runner doesn't support those.)
async function applyAll(db: Client, pending: MigrationFile[]): Promise<void> {
  if (pending.length === 0) {
    console.log("Nothing to apply: the database is up to date.");
    return;
  }
  for (const migration of pending) {
    await db.query("BEGIN");
    try {
      await db.query(migration.sql);
      await db.query("INSERT INTO public.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [
        migration.version,
        migration.name,
        migration.checksum,
      ]);
      await db.query("COMMIT");
      console.log(`✓ applied ${migration.fileName}`);
    } catch (error) {
      await db.query("ROLLBACK");
      throw new Error(`${migration.fileName} failed, and nothing from it was applied.\n  ${postgresMessage(error)}`);
    }
  }
  console.log(`Done: ${pending.length} migration(s) applied.`);
}

function printStatus(applied: AppliedMigration[], pending: MigrationFile[]): void {
  if (applied.length === 0 && pending.length === 0) {
    console.log("No migrations yet: db/migrations/ is empty.");
    return;
  }
  for (const done of applied) {
    console.log(`✓ ${done.version}_${done.name}.sql  (applied ${done.appliedAt?.toISOString() ?? ""})`);
  }
  for (const file of pending) console.log(`· ${file.fileName}  (waiting: run npm run db:migrate)`);
  console.log(`${applied.length} applied, ${pending.length} waiting.`);
}

// Postgres's own explanation, which is what you need to fix the SQL. This is
// your own terminal, so the SQL error is fine to show; the connection string
// never is.
function postgresMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { detail, hint } = error as Error & { detail?: string; hint?: string };
  return [error.message, detail && `Detail: ${detail}`, hint && `Hint: ${hint}`].filter(Boolean).join("\n  ");
}

main().catch((error: unknown) => {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
