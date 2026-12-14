// Gives the connector role (stockroom_app, created by migration 0006) a new
// random password on one Neon branch, and saves its connection string where
// it's needed. Run it once per branch, after `db:migrate`; run it again to
// rotate the password.
//
//   npm run db:connector-password               dev branch (from .dev.vars)
//   npm run db:connector-password:production    production branch (from .dev.vars.production)
//
// For a dedicated database, name it:  npm run db:connector-password -- HYPERDRIVE_RETAILER
//
// It connects as the OWNER (DATABASE_URL, or DATABASE_URL_RETAILER), because only a role with
// CREATEROLE can set another role's password. Then:
//   dev         writes the connector's string into .dev.vars as
//               CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE, the
//               name Wrangler reads for the HYPERDRIVE binding in `wrangler dev`.
//   production  writes it to .dev.vars.hyperdrive, for one
//               `wrangler hyperdrive create` (see the step's NOTES.md). Delete
//               that file straight after.
// Both files are git-ignored (.dev.vars and .dev.vars.*) and only you can
// read them. The password is never printed.
//
// A known limit: Neon's roles page warns that ALTER ROLE ... PASSWORD text can
// be recorded in pg_stat_statements, which only the owner role can read.
// Rotating the password (running this again) replaces it.

import { randomBytes } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";
import type { DatabaseBinding } from "../src/db/databases.ts";
import { describeDatabaseUrl } from "../src/db/url.ts";
import { databaseArgument, ownerUrl, ownerUrlName } from "./owner-url.ts";

const ROLE = "stockroom_app";
const STEP_DIR = join(import.meta.dirname, "..");
const DEV_VARS = join(STEP_DIR, ".dev.vars");
const PRODUCTION_VARS = join(STEP_DIR, ".dev.vars.production");
const HYPERDRIVE_FILE = join(STEP_DIR, ".dev.vars.hyperdrive");
const LOCAL_HYPERDRIVE_PREFIX = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_";

async function main(): Promise<void> {
  const target = process.argv[2];
  if (target !== "dev" && target !== "production") {
    throw new Error('Say which branch: "dev" or "production" (use the npm scripts).');
  }

  const database = databaseArgument(process.argv[3]);
  const owner = ownerUrl(database);
  if (target === "dev") await refuseProductionBranch(owner, database);
  console.log(`Branch: ${describeDatabaseUrl(owner)}`);

  // 32 random bytes as base64url: 43 characters of A-Z, a-z, 0-9, - and _.
  // None of them needs quoting in SQL or escaping in a URL. ALTER ROLE can't
  // take the password as a $1 parameter, which is why it has to be this safe.
  const password = randomBytes(32).toString("base64url");

  const db = new Client({ connectionString: owner, connectionTimeoutMillis: 15_000 });
  await db.connect();
  try {
    const { rows } = await db.query<{ ok: boolean }>(
      "SELECT NOT rolbypassrls AND NOT rolsuper AS ok FROM pg_roles WHERE rolname = $1",
      [ROLE],
    );
    if (rows.length === 0) throw new Error(`${ROLE} doesn't exist on this branch yet. Run the migrations first.`);
    if (!rows[0].ok) throw new Error(`${ROLE} can bypass row-level security. Re-run migration 0006 before using it.`);
    await db.query(`ALTER ROLE ${ROLE} WITH LOGIN PASSWORD '${password}'`);
  } finally {
    await db.end();
  }

  const connectorUrl = connectorUrlFrom(owner, password);
  if (target === "dev") {
    const localVar = `${LOCAL_HYPERDRIVE_PREFIX}${database}`;
    await setVar(DEV_VARS, localVar, connectorUrl);
    console.log(`✓ ${ROLE} has a new password. Its connection string is in .dev.vars as ${localVar}.`);
  } else {
    await writeFile(HYPERDRIVE_FILE, `${connectorUrl}\n`, { mode: 0o600 });
    await chmod(HYPERDRIVE_FILE, 0o600);
    console.log(`✓ ${ROLE} has a new password. Its connection string is in ${HYPERDRIVE_FILE}.`);
    console.log("  Use it once with `wrangler hyperdrive create` or `update`, then delete the file.");
  }
}

// The owner's string, with the connector's name and password. Same host (the
// direct one, without -pooler: Hyperdrive does the pooling), same database.
function connectorUrlFrom(ownerUrl: string, password: string): string {
  const url = new URL(ownerUrl);
  url.username = ROLE;
  url.password = password;
  // Back to Neon's own spelling. checkDatabaseUrl turned it into verify-full
  // for pg; Hyperdrive and Wrangler expect the standard sslmode=require.
  url.searchParams.set("sslmode", "require");
  url.searchParams.delete("channel_binding");
  return url.toString();
}

// A guard against setting up local development on the production branch:
// if .dev.vars.production exists and names the same database host, stop.
async function refuseProductionBranch(ownerUrl: string, database: DatabaseBinding): Promise<void> {
  const production = await readFile(PRODUCTION_VARS, "utf8").catch(() => "");
  const match = new RegExp(`^${ownerUrlName(database)}=(.+)$`, "m").exec(production);
  if (!match) return;
  const productionHost = new URL(match[1].trim()).hostname;
  if (productionHost === new URL(ownerUrl).hostname) {
    throw new Error(
      ".dev.vars points at the same branch as .dev.vars.production. Local work belongs on the dev branch " +
        "(step-08-dev, or the dedicated project's dev branch): put its owner string in .dev.vars.",
    );
  }
}

// Sets NAME=value in a .dev.vars-style file, replacing the line if it's there.
async function setVar(path: string, name: string, value: string): Promise<void> {
  const current = await readFile(path, "utf8").catch(() => "");
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, "m");
  const next = pattern.test(current)
    ? current.replace(pattern, () => line) // a function, so "$" in the value is never special
    : `${current}${current === "" || current.endsWith("\n") ? "" : "\n"}${line}\n`;
  await writeFile(path, next, { mode: 0o600 });
  await chmod(path, 0o600);
}

main().catch((error: unknown) => {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
