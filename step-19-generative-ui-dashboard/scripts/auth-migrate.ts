// Applies the D1 (auth) migrations in migrations/ to one environment's
// sign-in database:
//   npm run auth:migrate:local        the local copy `cf dev` uses
//   npm run auth:migrate:staging      staging's database
//   npm run auth:migrate:production   production's, after staging worked
//
// `cf d1 migrations apply` takes the database's ID, not its name or binding.
// Rather than repeat the IDs in package.json, this script reads them from the
// one place the Worker needs them: the switch in cloudflare.config.ts.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isDeployed, readEnvironment } from "./environment.ts";

const where = process.argv[2];

function databaseId(): string {
  if (isDeployed(where)) return readEnvironment(where).authDb;
  if (where !== "local") throw new Error('Say where to apply the migrations: "local", "staging" or "production".');
  // The local copy is stored under dev's made-up ID. npm runs scripts from the
  // step folder, so the path is relative to it.
  const match = /authDb: "(00000000-[0-9a-f-]{27})"/.exec(readFileSync("cloudflare.config.ts", "utf8"));
  if (match === null) throw new Error("Couldn't find dev's authDb in cloudflare.config.ts.");
  return match[1];
}

// The Cloudflare CLI installed in this step (the same one `npm run dev` uses).
const args = ["node_modules/cf/bin/cf", "d1", "migrations", "apply", databaseId(), "--dir", "migrations"];
if (where === "local") args.push("--local");

const result = spawnSync(process.execPath, args, { stdio: "inherit" });
process.exit(result.status ?? 1);
