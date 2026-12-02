// The Worker's only way to reach Neon. Tools call withDb(); nothing else opens
// a connection.
//
// From step 6 the Worker reaches Neon through Cloudflare Hyperdrive (the
// HYPERDRIVE binding in wrangler.jsonc), never with a connection string of
// its own. Hyperdrive keeps a pool of connections to Neon open, near the
// database, and hands this Worker a local address to connect to:
//   - no TCP + TLS + password handshake to Neon on every tool call, so a call
//     costs one round trip to Hyperdrive instead of several to Neon;
//   - many Worker requests share a few Neon connections, so a busy hour can't
//     run Neon out of connections;
//   - Hyperdrive connects as the connector role (stockroom_app, migration
//     0006), which can't change the schema and can't bypass row-level
//     security. The owner's string never reaches the Worker in production.
// Hyperdrive's query cache is turned off for this database (see NOTES.md).
//
// Locally, `wrangler dev` and the tests point the same binding straight at
// your dev branch, from CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
// in .dev.vars, so the code is identical everywhere.
//
// Why pg (node-postgres): Hyperdrive is used with a standard Postgres driver,
// and pg supports real transactions, which step 6's row-level security needs.

import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describeDatabaseUrl } from "./url";

// Long enough for Neon to wake a sleeping compute (a cold start takes a few
// hundred milliseconds), short enough that a stuck call fails clearly instead
// of hanging the user's conversation.
const CONNECT_TIMEOUT_MS = 10_000;
// The 5-second statement timeout is no longer SET here after connecting. It
// is a default of the stockroom_app role (migration 0006): Hyperdrive pools
// connections in transaction mode, so a session-wide SET would stay on a
// shared connection and carry over into other requests.

// What a tool sees when the database fails. Its message is safe to show the
// model: no connection string, no SQL, no rows. The Postgres error code (for
// example 42P01, "table does not exist") is kept for logs and tests.
export class DatabaseError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
    this.name = "DatabaseError";
  }
}

// Opens a connection, runs `work`, and always closes the connection again.
//
// One new client for every call, never one shared across requests: a Worker
// must not keep anything in memory between requests (book lesson 17.4), and
// Cloudflare's Hyperdrive guide says the same. That is now cheap, because the
// "connection" is to Hyperdrive, which keeps the real ones to Neon warm.
export async function withDb<T>(work: (db: Client) => Promise<T>): Promise<T> {
  const connectionString = env.HYPERDRIVE.connectionString;
  const db = new Client({ connectionString, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });

  // Without a listener, an "error" event on the client is thrown as an
  // unhandled error. One arrives on every close on Workers (pg-cloudflare
  // reports its own socket closing as an error), so once we are closing it is
  // expected and ignored. A failure during a query still reaches that query's
  // own promise, so anything else only needs logging.
  let closing = false;
  db.on("error", (error) => {
    if (!closing) console.warn("neon.connection_error", { code: codeOf(error) });
  });
  const close = async () => {
    closing = true;
    // A failure to close is not worth failing the user's call for.
    await db.end().catch(() => {});
  };

  try {
    await db.connect();
  } catch (error) {
    await close();
    // Log where we tried to connect and the error code only: pg's messages
    // can echo parts of what was sent, and logs are kept.
    console.error("neon.connect_failed", { target: describeDatabaseUrl(connectionString), code: codeOf(error) });
    throw new DatabaseError("The sales database didn't answer. Try again in a moment.", codeOf(error));
  }

  try {
    return await work(db);
  } catch (error) {
    if (error instanceof DatabaseError) throw error;
    console.error("neon.query_failed", { code: codeOf(error) });
    throw new DatabaseError("The sales database couldn't answer that request.", codeOf(error));
  } finally {
    // Close even when the query failed, so no connection is left open on Neon.
    await close();
  }
}

// Runs `work` in one transaction: every statement in it is saved together
// when it returns, or none of them is if anything throws (including a
// failed statement, which Postgres reports as a thrown error). So an order is
// never saved without its lines, or with only some of them.
//
// On a pooled connection the transaction also matters for another reason:
// Hyperdrive lends a connection to one transaction at a time, so everything
// inside it runs on the same Neon connection. Step 6's row-level security
// (forTenant) builds on exactly this.
export async function withTransaction<T>(work: (db: Client) => Promise<T>): Promise<T> {
  return withDb(async (db) => {
    await db.query("BEGIN");
    try {
      const result = await work(db);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      // If the connection itself broke, ROLLBACK fails too; the original
      // error is the one worth reporting, and Postgres discards the
      // unfinished transaction when the connection closes anyway.
      await db.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}

function codeOf(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") return error.code;
  return undefined;
}
