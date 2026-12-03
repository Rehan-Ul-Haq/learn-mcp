// Used only by the Better Auth CLI to generate the D1 schema. Never deployed.
//
// The CLI runs in Node, so it can't reach D1 or load the Worker's
// "cloudflare:workers" module. It only needs the plugin list to know which
// tables to create, so it builds an auth instance from the same options as
// the Worker (src/auth/options.ts), with placeholder values and a throwaway
// in-memory SQLite database. SQLite is the SQL dialect D1 speaks, so the
// generated SQL runs on D1 unchanged.
//
// After changing a plugin (or another option that adds tables, such as
// rateLimit.storage), write a NEW migration file; never edit one that has
// already been applied. The CLI always prints the WHOLE schema (its database
// here is empty), so generate it somewhere else and copy only what's new:
//   npx auth generate --config auth.cli.ts --output /tmp/schema.sql --yes
//   compare /tmp/schema.sql with migrations/, and put the new statements in
//   migrations/000N_<what_changed>.sql (0002_rate_limit.sql is an example)
// then apply it with: npx wrangler d1 migrations apply AUTH_DB --local

import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { authOptions } from "./src/auth/options";

export const auth = betterAuth({
  database: new DatabaseSync(":memory:"),
  ...authOptions({
    baseURL: "http://localhost:8787",
    secret: "cli-only-placeholder-secret-not-used-for-anything",
    resource: "http://localhost:8787/mcp",
    // Schema generation never fetches a client's metadata document.
    fetchClientMetadataResource: () => Promise.reject(new Error("auth.cli.ts never fetches")),
  }),
});
