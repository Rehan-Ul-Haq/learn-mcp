// Applies the D1 (auth) migrations in migrations/ to this step's sign-in
// database:
//   npm run auth:migrate:local    the local copy `cf dev` and the tests use
//   npm run auth:migrate:remote   the deployed database
//
// `cf d1 migrations apply` takes the database's ID, not its name or binding.
// Rather than repeat the ID in package.json, this script reads it from the one
// place the Worker needs it: the AUTH_DB binding in cloudflare.config.ts. So
// the ID is written once, and a new step changes it in one file only.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const where = process.argv[2];
if (where !== "local" && where !== "remote") {
  throw new Error('Say where to apply the migrations: "local" or "remote".');
}

// The AUTH_DB block in cloudflare.config.ts: bindings.d1({ name: "...", id: "..." }).
// npm runs scripts from the step folder, so the path is relative to it.
const config = readFileSync("cloudflare.config.ts", "utf8");
const match = /AUTH_DB:\s*bindings\.d1\(\{[^}]*?\bid:\s*"([0-9a-f-]{36})"/s.exec(config);
if (match === null) {
  throw new Error("Couldn't find the AUTH_DB binding's id in cloudflare.config.ts.");
}
const databaseId = match[1];

// The Cloudflare CLI installed in this step (the same one `npm run dev` uses).
const args = ["node_modules/cf/bin/cf", "d1", "migrations", "apply", databaseId, "--dir", "migrations"];
if (where === "local") args.push("--local");

const result = spawnSync(process.execPath, args, { stdio: "inherit" });
process.exit(result.status ?? 1);
