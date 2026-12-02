// The rules of the migration runner, with no database and no files, so the
// tests can check them directly (test/migrations.test.ts).
// scripts/migrate.ts does the reading, connecting and running.
//
// A migration is a numbered SQL file in db/migrations/, such as
// 0001_staging_flat_sales.sql. Each one changes the schema once, in order,
// so every database (step-06-dev, step-06, a fresh test branch) ends up with
// exactly the same tables (book lesson 19.6).

import { createHash } from "node:crypto";

// Four digits, an underscore, then a lowercase name: 0001_staging_flat_sales.sql
export const FILE_NAME = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export interface MigrationFile {
  version: string; // "0001"
  name: string; // "staging_flat_sales"
  fileName: string; // "0001_staging_flat_sales.sql"
  sql: string;
  checksum: string; // SHA-256 of the file, to notice edits after it ran
}

// One row of the schema_migrations table: a migration that already ran.
export interface AppliedMigration {
  version: string;
  name: string;
  checksum: string;
  appliedAt?: Date;
}

// The same file must give the same checksum on every computer. Git on Windows
// may check files out with \r\n line endings, so those are counted as \n.
export function checksumOf(sql: string): string {
  return createHash("sha256").update(sql.replaceAll("\r\n", "\n")).digest("hex");
}

// Turns the files in db/migrations/ into migrations, in number order.
// Files that don't end in .sql (a .gitkeep, say) are ignored; a .sql file
// with the wrong kind of name is refused, so it can't be silently skipped.
export function readMigrationFiles(files: { fileName: string; contents: string }[]): MigrationFile[] {
  const migrations: MigrationFile[] = [];
  for (const { fileName, contents } of files) {
    if (!fileName.endsWith(".sql")) continue;
    const match = FILE_NAME.exec(fileName);
    if (!match) {
      throw new Error(
        `${fileName}: migration files are named like 0001_create_customers.sql ` +
          "(four digits, an underscore, then lowercase letters, digits and underscores).",
      );
    }
    migrations.push({ version: match[1], name: match[2], fileName, sql: contents, checksum: checksumOf(contents) });
  }

  migrations.sort((a, b) => a.version.localeCompare(b.version));
  for (let i = 1; i < migrations.length; i++) {
    if (migrations[i].version === migrations[i - 1].version) {
      throw new Error(
        `${migrations[i - 1].fileName} and ${migrations[i].fileName} have the same number. Each migration needs its own.`,
      );
    }
  }
  return migrations;
}

// Compares the files with what already ran, and returns the migrations still
// to run, in order. It refuses anything that would make databases differ:
// - a migration that ran but whose file has since changed or disappeared,
//   because other databases ran the old version and would never see the edit
// - a new file numbered before one that already ran, because databases that
//   are already ahead would never run it
export function planMigrations(files: MigrationFile[], applied: AppliedMigration[]): MigrationFile[] {
  const fileByVersion = new Map(files.map((file) => [file.version, file]));

  for (const done of applied) {
    const file = fileByVersion.get(done.version);
    const ranAs = `${done.version}_${done.name}.sql`;
    if (!file) {
      throw new Error(
        `${ranAs} already ran on this database, but it is missing from db/migrations/. ` +
          "Put it back: a migration that has run is never deleted.",
      );
    }
    if (file.name !== done.name) {
      throw new Error(`${ranAs} already ran, but its file is now called ${file.fileName}. Rename it back.`);
    }
    if (file.checksum !== done.checksum) {
      throw new Error(
        `${file.fileName} has changed since it ran on this database. Undo the edit, and make the change ` +
          "in a new migration with the next number instead.",
      );
    }
  }

  const appliedVersions = new Set(applied.map((done) => done.version));
  const latest = applied.map((done) => done.version).sort().at(-1);
  const pending = files.filter((file) => !appliedVersions.has(file.version));
  for (const file of pending) {
    if (latest !== undefined && file.version < latest) {
      throw new Error(
        `${file.fileName} is numbered before ${latest}, which already ran here. Give it the next free number instead.`,
      );
    }
  }
  return pending;
}
