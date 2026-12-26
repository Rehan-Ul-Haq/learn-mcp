// Shows the newest events in the outbox, as the owner, so you can confirm an
// event was recorded and whether the queue consumer has published it
// (delivered it to every webhook, or found none to deliver to).
//
//   npm run events:recent                         dev branch, every company
//   npm run events:recent:staging                 staging branch
//   npm run events:recent:production              production branch
//   npm run events:recent:production -- HYPERDRIVE_RETAILER   the dedicated database
//
// Read-only: one SELECT, in a READ ONLY transaction. It prints each event's
// company, name, time, whether it is published, and its payload: the
// payload is what clients receive, so it holds no personal data. The
// connection string is never printed.

import { Client } from "pg";
import { describeDatabaseUrl } from "../src/db/url.ts";
import { databaseArgument, ownerUrl } from "./owner-url.ts";

const LIMIT = 15;

async function main(): Promise<void> {
  const database = databaseArgument(process.argv[2]);
  const url = ownerUrl(database);
  console.log(`${database}: ${describeDatabaseUrl(url)}`);
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    await db.query("BEGIN READ ONLY");
    const { rows } = await db.query<{
      org_id: string;
      name: string;
      created_at: Date;
      published_at: Date | null;
      data: Record<string, unknown>;
    }>(
      `SELECT org_id, name, created_at, published_at, data
         FROM event_outbox ORDER BY seq DESC LIMIT $1`,
      [LIMIT],
    );
    await db.query("COMMIT");
    if (rows.length === 0) {
      console.log("No events yet.");
      return;
    }
    for (const row of rows) {
      const sent = row.published_at
        ? `published after ${((row.published_at.getTime() - row.created_at.getTime()) / 1000).toFixed(1)} s`
        : "NOT published yet";
      console.log(`${row.created_at.toISOString()}  ${row.org_id.slice(0, 10)}…  ${row.name.padEnd(24)} ${sent}`);
      console.log(`    ${JSON.stringify(row.data)}`);
    }
  } finally {
    await db.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
