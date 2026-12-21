import { bindings, defineConfig } from "cf/config";
// The Worker's entry point. Importing it this way (instead of giving its path
// as a string) lets `cf workers types` work out the Worker's exports.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// This step's Cloudflare configuration, read by the Cloudflare CLI (`cf dev`,
// `cf build`, `cf deploy`), by Cloudflare's Vite plugin (vite.config.ts) and
// by the tests (vitest.config.ts). It replaces step 7's wrangler.jsonc.

// The Worker's origin. Better Auth builds every URL it publishes from it, so
// it must be where the Worker really runs: the local server during `cf dev`
// (mode "development"), the live URL when built for `cf deploy`. Chosen here
// because `cf dev` doesn't take these two values from .dev.vars, as Wrangler
// did: without this, the local server sent sign-in to the live one.
// (The tests set their own, in vitest.config.ts.)
const LIVE_ORIGIN = "https://learn-mcp-step-09.sr-rehan.workers.dev";
const LOCAL_ORIGIN = "http://localhost:5173";

export default defineConfig(({ mode }) => ({
  worker: {
    // Each step deploys as its own Worker, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-09",
    // The day this step was created, in UTC. Node.js compatibility is on by
    // default from 2026-08-04, so no nodejs_compat flag is needed.
    compatibilityDate: "2026-12-21",
    entrypoint,
    // Everything the Worker reads from `env`. There is no DATABASE_URL: the
    // Worker reaches Neon only through the Hyperdrive bindings below.
    env: {
      // The one secret: it signs sessions and encrypts the token-signing keys
      // stored in D1. Only its name is here. You set the deployed value in
      // your own terminal with `npx cf workers secrets update BETTER_AUTH_SECRET`;
      // locally it comes from .dev.vars.
      BETTER_AUTH_SECRET: bindings.secret(),

      // Public settings (not secrets: both URLs appear in the discovery
      // metadata). Local or live, by mode (above).
      // This Worker's origin. Better Auth builds every URL it publishes from it.
      BETTER_AUTH_URL: bindings.text(mode === "development" ? LOCAL_ORIGIN : LIVE_ORIGIN),
      // The MCP endpoint that access tokens are issued for (their audience).
      MCP_RESOURCE_URL: bindings.text(`${mode === "development" ? LOCAL_ORIGIN : LIVE_ORIGIN}/mcp`),

      // Better Auth's database: users, sessions, signing keys, OAuth clients
      // and tokens, companies and members. Auth data only; business data is in
      // Neon. Created with: npx cf d1 create --name learn-mcp-step-09-auth
      // Each step has its own auth database: Better Auth encrypts the
      // token-signing keys it stores here with BETTER_AUTH_SECRET, so a
      // database can only be shared by Workers with the same secret, and
      // nothing done in step 9 can then break step 8 while it is graded.
      // The schema comes from migrations/ (generated from src/auth/options.ts)
      // and is applied with `npm run auth:migrate:local`, then
      // `npm run auth:migrate:remote` (both scripts name this database's ID,
      // because `cf d1 migrations apply` takes an ID, not a name or binding).
      // Don't confuse the two migration folders: migrations/ is D1 (auth), and
      // db/migrations/ is Neon (sales), applied with `npm run db:migrate`.
      // `cf dev` and the tests use a local copy of D1, not this database.
      AUTH_DB: bindings.d1({
        name: "learn-mcp-step-09-auth",
        id: "88d5978b-f65d-4aba-a097-49598131a25f",
      }),

      // Neon, through Cloudflare Hyperdrive: a pool of connections to the
      // step-09 branch (production), kept open near the database. Hyperdrive
      // connects as the connector role stockroom_app
      // (db/migrations/0006_connector_role.sql), which can read the business
      // tables and insert orders but can't change the schema and can't bypass
      // row-level security. The owner role (neondb_owner) only runs
      // migrations, from your computer.
      // Created by you, in your own terminal, because the request holds the
      // role's password (docs/cloudflare-cli-with-your-agent.md):
      //   npx cf hyperdrive create --body "$(cat hyperdrive.json)"
      // Query caching is OFF on purpose: a cache keys on the SQL and its
      // parameters, and never sees the company set with set_config, so it
      // could hand one company another company's cached rows (book lesson 19.9).
      // The code reads it as env.HYPERDRIVE.connectionString (src/db/client.ts).
      // Locally, `npm run dev` and the tests use your step-09-dev branch
      // instead, from CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
      // in .dev.vars.
      // TODO before the first deploy: the ID of the learn-mcp-step-09 config.
      // Until then this placeholder keeps step 9 off step 8's pool; locally the
      // binding uses .dev.vars instead, so `npm run dev` and the tests work.
      HYPERDRIVE: bindings.hyperdrive({
        id: "00000000000000000000000000000009",
      }),
      // A dedicated database, for the one enterprise company whose row in the
      // tenants table names this binding (src/db/router.ts). Same role, same
      // migrations, caching off. Created the same way, named
      // learn-mcp-step-09-retailer.
      // TODO before the first deploy: the ID of learn-mcp-step-09-retailer.
      HYPERDRIVE_RETAILER: bindings.hyperdrive({
        id: "00000000000000000000000000000019",
      }),

      // A cache of each company's settings (src/tenant/settings.ts). Every key
      // is built with tenantKey(), so it starts with the company. Neon has the
      // originals. Created with:
      //   npx cf kv namespaces create --title learn-mcp-step-09-settings
      SETTINGS: bindings.kv({
        id: "1df88520a4c647ffbc7bce930692e9ea",
      }),

      // Workers AI, for embeddings: env.AI.run("@cf/baai/bge-m3", ...) in
      // src/search/embed.ts. Workers AI can't run on your computer, so during
      // `npm run dev` the calls go to Cloudflare (remote: true): you need to
      // be signed in to cf, and they count against the daily free allowance.
      // The tests never call it (vitest.config.ts turns remote bindings off).
      AI: bindings.ai({ dev: { remote: true } }),
      // Which embedder the server uses: "workers-ai" (bge-m3) or "test" (the
      // word-list stand-in in src/search/vectors.ts, for tests). The question
      // and the passages must come from the same one.
      EMBEDDINGS: bindings.text("workers-ai"),
    },
  },
}));
