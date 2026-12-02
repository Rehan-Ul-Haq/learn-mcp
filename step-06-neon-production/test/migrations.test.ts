// The migration runner's rules (scripts/migrations.ts), checked without a
// database: what counts as a migration file, and what is allowed to run.

import { describe, expect, it } from "vitest";
import { type AppliedMigration, checksumOf, planMigrations, readMigrationFiles } from "../scripts/migrations";

const files = readMigrationFiles([
  { fileName: "0002_create_customers.sql", contents: "CREATE TABLE customers (id int);" },
  { fileName: "0001_staging_flat_sales.sql", contents: "CREATE TABLE flat_sales (id int);" },
  { fileName: ".gitkeep", contents: "" },
]);

function ran(version: string, name: string, contents: string): AppliedMigration {
  return { version, name, checksum: checksumOf(contents) };
}

describe("readMigrationFiles", () => {
  it("keeps only .sql files, in number order", () => {
    expect(files.map((f) => f.fileName)).toEqual(["0001_staging_flat_sales.sql", "0002_create_customers.sql"]);
  });

  it.each(["1_customers.sql", "0001-customers.sql", "0001_Customers.sql", "0001_customers.SQL.sql"])(
    "refuses a .sql file named %s, instead of silently skipping it",
    (fileName) => {
      expect(() => readMigrationFiles([{ fileName, contents: "" }])).toThrow("named like 0001_");
    },
  );

  it("refuses two files with the same number", () => {
    expect(() =>
      readMigrationFiles([
        { fileName: "0001_a.sql", contents: "" },
        { fileName: "0001_b.sql", contents: "" },
      ]),
    ).toThrow("same number");
  });

  it("gives the same checksum for Windows and Unix line endings", () => {
    expect(checksumOf("SELECT 1;\r\nSELECT 2;\r\n")).toBe(checksumOf("SELECT 1;\nSELECT 2;\n"));
  });
});

describe("planMigrations", () => {
  it("runs everything on a fresh database", () => {
    expect(planMigrations(files, []).map((f) => f.version)).toEqual(["0001", "0002"]);
  });

  it("skips what already ran", () => {
    const applied = [ran("0001", "staging_flat_sales", "CREATE TABLE flat_sales (id int);")];
    expect(planMigrations(files, applied).map((f) => f.version)).toEqual(["0002"]);
  });

  it("runs nothing when the database is up to date", () => {
    const applied = [
      ran("0001", "staging_flat_sales", "CREATE TABLE flat_sales (id int);"),
      ran("0002", "create_customers", "CREATE TABLE customers (id int);"),
    ];
    expect(planMigrations(files, applied)).toEqual([]);
  });

  it("refuses a migration edited after it ran", () => {
    const applied = [ran("0001", "staging_flat_sales", "CREATE TABLE flat_sales (id bigint);")];
    expect(() => planMigrations(files, applied)).toThrow("has changed since it ran");
  });

  it("refuses when a migration that ran has been deleted", () => {
    const applied = [ran("0003", "add_orders", "CREATE TABLE orders (id int);")];
    expect(() => planMigrations(files, applied)).toThrow("missing from db/migrations/");
  });

  it("refuses when a migration that ran has been renamed", () => {
    const applied = [ran("0001", "flat_sales", "CREATE TABLE flat_sales (id int);")];
    expect(() => planMigrations(files, applied)).toThrow("Rename it back");
  });

  it("refuses a new file numbered before one that already ran", () => {
    const later = readMigrationFiles([
      { fileName: "0001_staging_flat_sales.sql", contents: "A" },
      { fileName: "0002_late_arrival.sql", contents: "B" },
      { fileName: "0003_create_orders.sql", contents: "C" },
    ]);
    const applied = [ran("0001", "staging_flat_sales", "A"), ran("0003", "create_orders", "C")];
    expect(() => planMigrations(later, applied)).toThrow("numbered before 0003");
  });
});
