// Gives the connector role (stockroom_app, created by migration 0006) a new
// random password on one Neon branch, and saves its connection string where
// it's needed. Run it once per branch, after `db:migrate`; run it again to
// rotate the password.
//
//   npm run db:connector-password               dev branch (from .dev.vars)
//   npm run db:connector-password:staging       staging branch (from .dev.vars.staging)
//   npm run db:connector-password:production    production branch (from .dev.vars.production)
//
// For a dedicated database, name it:  npm run db:connector-password -- HYPERDRIVE_RETAILER
//
// It connects as the OWNER (DATABASE_URL, or DATABASE_URL_RETAILER), because only a role with
// CREATEROLE can set another role's password. Then:
//   dev         writes the connector's string into .dev.vars as
//               CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE, the
//               name the local Workers runtime reads for the HYPERDRIVE
//               binding (`npm run dev` and the tests).
//   staging and production  write hyperdrive.json, the request for one
//                 npx cf hyperdrive create --body "$(cat hyperdrive.json)"
//               which you run in your own terminal. It names the config,
//               points it at this branch as the connector, and turns query
//               caching off. Delete the file straight after.
// Both files are git-ignored (.dev.vars and hyperdrive.json, in the repo's
// .gitignore) and only you can read them. The password is never printed, and
// Claude never needs to open either file.
//
// docs/cloudflare-cli-with-your-agent.md has Claude write hyperdrive.json with
// a placeholder for you to paste the password over. Here nobody knows the
// password (this script makes it up), so the script writes the whole file.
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
import { isDeployed, readEnvironment } from "./environment.ts";
import { databaseArgument, ownerUrl, ownerUrlName } from "./owner-url.ts";

const ROLE = "stockroom_app";
const STEP_DIR = join(import.meta.dirname, "..");
const DEV_VARS = join(STEP_DIR, ".dev.vars");
// Where each environment's owner strings are.
const VARS = { dev: DEV_VARS, staging: join(STEP_DIR, ".dev.vars.staging"), production: join(STEP_DIR, ".dev.vars.production") };
type Target = keyof typeof VARS;
const HYPERDRIVE_FILE = join(STEP_DIR, "hyperdrive.json");
// What each database's Hyperdrive config adds to the Worker's name.
const HYPERDRIVE_SUFFIX: Record<DatabaseBinding, string> = { HYPERDRIVE: "", HYPERDRIVE_RETAILER: "-retailer" };
const LOCAL_HYPERDRIVE_PREFIX = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_";

async function main(): Promise<void> {
  const target = process.argv[2];
  if (target !== "dev" && !isDeployed(target)) {
    throw new Error('Say which branch: "dev", "staging" or "production" (use the npm scripts).');
  }

  const database = databaseArgument(process.argv[3]);
  const owner = ownerUrl(database);
  await refuseSharedBranch(target, owner, database);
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
    const name = `${readEnvironment(target).worker}${HYPERDRIVE_SUFFIX[database]}`;
    await writeFile(HYPERDRIVE_FILE, `${hyperdriveRequest(name, connectorUrl)}\n`, { mode: 0o600 });
    await chmod(HYPERDRIVE_FILE, 0o600);
    console.log(`✓ ${ROLE} has a new password. The request for ${name} is in hyperdrive.json.`);
    console.log('  In your own terminal, in this folder: npx cf hyperdrive create --body "$(cat hyperdrive.json)"');
    console.log(`  Put the ID it prints in cloudflare.config.ts (${target}, ${database}), then delete hyperdrive.json.`);
  }
}

// The owner's string, with the connector's name and password. Same host (the
// direct one, even if the pooled string was pasted: Hyperdrive does the
// pooling), same database.
function connectorUrlFrom(ownerUrl: string, password: string): string {
  const url = new URL(ownerUrl);
  url.hostname = url.hostname.replace("-pooler.", ".");
  url.username = ROLE;
  url.password = password;
  // Back to Neon's own spelling. checkDatabaseUrl turned it into verify-full
  // for pg; Hyperdrive and the local Workers runtime expect the standard sslmode=require.
  url.searchParams.set("sslmode", "require");
  url.searchParams.delete("channel_binding");
  return url.toString();
}

// The body of Cloudflare's "create a Hyperdrive config" request. Query caching
// is disabled here because `cf hyperdrive create` has no flag for it: a cache
// can't see the company set with set_config, so it could hand one company
// another company's rows (book lesson 19.9).
function hyperdriveRequest(name: string, connectorUrl: string): string {
  const url = new URL(connectorUrl);
  return JSON.stringify(
    {
      name,
      origin: {
        scheme: "postgres",
        host: url.hostname,
        port: Number(url.port || 5432),
        database: url.pathname.slice(1),
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
      },
      caching: { disabled: true },
    },
    null,
    2,
  );
}

// A guard against giving one environment's password to another's branch: if
// another environment's file names the same database host, stop.
async function refuseSharedBranch(target: Target, ownerUrl: string, database: DatabaseBinding): Promise<void> {
  const host = (url: string) => new URL(url).hostname.replace("-pooler.", ".");
  for (const [other, path] of Object.entries(VARS)) {
    if (other === target) continue;
    const text = await readFile(path, "utf8").catch(() => "");
    const match = new RegExp(`^${ownerUrlName(database)}=(.+)$`, "m").exec(text);
    if (match && host(match[1].trim()) === host(ownerUrl)) {
      throw new Error(`${target} and ${other} point at the same branch for ${database}. Each environment needs its own: check their .dev.vars files.`);
    }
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
