// Database helpers for tests only.
//
// The code under test connects through the HYPERDRIVE binding as the
// connector role (stockroom_app). Some tests need more than the connector may
// do: checking the schema's own constraints with UPDATEs and DELETEs, or
// looking at every company's rows to prove a tool didn't return them. Those
// use withOwnerDb(), which connects as the owner of your step-14-dev branch.
// Nothing in src/ can reach it: TEST_OWNER_DATABASE_URL exists only in tests
// (vitest.config.ts).

import { env } from "cloudflare:workers";
import { Client } from "pg";
import { checkDatabaseUrl } from "../../src/db/url";

const testEnv = env as Env & { TEST_OWNER_DATABASE_URL?: string };

// The owner's string, or a clear message if .dev.vars doesn't have one.
export function ownerDatabaseUrl(): string {
  if (!testEnv.TEST_OWNER_DATABASE_URL) {
    throw new Error("These tests need DATABASE_URL in .dev.vars: the owner string of your step-14-dev branch.");
  }
  return checkDatabaseUrl(testEnv.TEST_OWNER_DATABASE_URL);
}

// Fails with a clear message when .dev.vars has no connector string, instead
// of a confusing connection error from the placeholder in vitest.config.ts.
export function requireConnector(database: "HYPERDRIVE" | "HYPERDRIVE_RETAILER" = "HYPERDRIVE"): void {
  if (new URL(env[database].connectionString).username === "missing") {
    throw new Error(
      `These tests need CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${database} in .dev.vars ` +
        `(run npm run db:connector-password -- ${database}).`,
    );
  }
}

// Runs `work` as the owner, then closes the connection.
export async function withOwnerDb<T>(work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: ownerDatabaseUrl(), connectionTimeoutMillis: 10_000 });
  // pg-cloudflare reports its own socket closing as an error; ignore it.
  db.on("error", () => {});
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end().catch(() => {});
  }
}
