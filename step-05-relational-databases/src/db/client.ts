// The Worker's only way to reach Neon. Tools call withDb(); nothing else opens
// a connection.
//
// Why pg (node-postgres): it is a standard Postgres driver that runs on
// Workers over Cloudflare's TCP sockets. Step 6 puts Cloudflare Hyperdrive in
// front of Neon, and Hyperdrive is used with exactly this kind of driver, so
// that change is one line (the connection string). It also supports real
// transactions, which step 6's row-level security needs.

import { env } from "cloudflare:workers";
import { Client } from "pg";
import { checkDatabaseUrl, describeDatabaseUrl } from "./url";

// Long enough for Neon to wake a sleeping compute (a cold start takes a few
// hundred milliseconds), short enough that a stuck call fails clearly instead
// of hanging the user's conversation.
const CONNECT_TIMEOUT_MS = 10_000;
// Postgres itself cancels any one statement that runs longer than this. Set
// with SET after connecting, because Neon's proxy ignores the timeout pg would
// otherwise send while connecting (test/neon.test.ts checks it really applies).
const SET_STATEMENT_TIMEOUT = "SET statement_timeout = '5s'";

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
// One new connection for every call, never one shared across requests: a
// Worker must not keep anything in memory between requests (book lesson
// 17.4), and a connection left open belongs to one request's I/O. The cost is
// a fresh encrypted connection each time; step 6's Hyperdrive removes it by
// keeping a pool of connections warm near Neon.
export async function withDb<T>(work: (db: Client) => Promise<T>): Promise<T> {
  const connectionString = checkDatabaseUrl(env.DATABASE_URL);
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
    await db.query(SET_STATEMENT_TIMEOUT);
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

function codeOf(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") return error.code;
  return undefined;
}
