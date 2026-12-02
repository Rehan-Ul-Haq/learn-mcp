// A real connection from the Workers runtime to Neon: your step-05-dev branch,
// through DATABASE_URL in .dev.vars (vitest.config.ts passes it in). It only
// reads, so it never changes your data.

import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { checkDatabaseUrl } from "../src/db/url";

function requireTestDatabase(): string {
  if (!env.DATABASE_URL) {
    throw new Error("These tests need DATABASE_URL in .dev.vars, pointing at your step-05-dev branch.");
  }
  return env.DATABASE_URL;
}

describe("the Worker connects to Neon", () => {
  it("connects with TLS and a 5-second statement timeout", async () => {
    requireTestDatabase();
    const result = await withDb(async (db) => {
      const { rows } = await db.query<{ database: string; timeout: string }>(
        "SELECT current_database() AS database, current_setting('statement_timeout') AS timeout",
      );
      // Our side of the connection. (Postgres's own pg_stat_ssl can't tell
      // us: on Neon it describes the hop from Neon's proxy to the database.)
      // pg holds TLS options here, or false for none. rejectUnauthorized:
      // false would mean "encrypt, but accept any certificate".
      const tls = db.ssl as boolean | { rejectUnauthorized?: boolean };
      return {
        ...rows[0],
        tls: tls !== false,
        checksCertificate: typeof tls === "object" && tls.rejectUnauthorized !== false,
      };
    });
    expect(result).toEqual({ database: "neondb", timeout: "5s", tls: true, checksCertificate: true });
  });

  it("is refused by Neon without encryption, so TLS isn't optional", async () => {
    const url = new URL(checkDatabaseUrl(requireTestDatabase()));
    url.searchParams.delete("sslmode"); // pg reads sslmode from the string over the ssl option
    const plain = new Client({ connectionString: url.toString(), ssl: false, connectionTimeoutMillis: 10_000 });
    plain.on("error", () => {}); // the refusal arrives as the connect() rejection below
    await expect(plain.connect()).rejects.toThrow();
    await plain.end().catch(() => {});
  });

  it("hides the database's own error from the caller, keeping only its code", async () => {
    requireTestDatabase();
    const error = await withDb((db) => db.query("SELECT * FROM a_table_that_does_not_exist")).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ name: "DatabaseError", code: "42P01" }); // 42P01: undefined table
    expect((error as Error).message).toBe("The sales database couldn't answer that request.");
    expect((error as Error).message).not.toContain("a_table_that_does_not_exist");
  });
});
