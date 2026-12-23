import { bindings, defineConfig, exports, triggers } from "cf/config";
import type { EventMessage } from "./src/events/outbox.ts";
import type { OrderImportMessage } from "./src/imports/messages.ts";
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
const LIVE_ORIGIN = "https://learn-mcp-step-17.stockroom-16.workers.dev";
const LOCAL_ORIGIN = "http://localhost:5173";

export default defineConfig(({ mode }) => ({
  // Step 16 onward deploys to my third Cloudflare account: the first one
  // reached the free plan's limit of 10 Hyperdrive configs at step 11, and the
  // second one (steps 11 to 15, two configs each) at step 15. Naming it here
  // makes a deploy from any other account fail, so this step can never land
  // next to the steps waiting to be graded. An account ID isn't a secret; it
  // can't be used without a login.
  accountId: "31ec4b7fa567c6def57f929d18868f84",
  worker: {
    // Each step deploys as its own Worker, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-17",
    // Step 17: Workers Logs and traces (OBSERVABILITY.md says where to look).
    observability: {
      // URLs lose their query string before anything is stored: an invite
      // link (/accept-invite?id=...) and the sign-in pages carry IDs, states
      // and codes there.
      redactQueryString: true,
      logs: {
        enabled: true,
        // Every line. A busy server would sample (0.1 keeps one request in
        // ten), but then a customer's failed call may be one that wasn't kept.
        headSamplingRate: 1,
        // Off: Cloudflare's own line per request holds the visitor's IP
        // address and headers. The trace has the path, status and timing.
        invocationLogs: false,
      },
      // Traces are off unless asked for. Both share the free plan's 0.5 GB a
      // day and are kept for 7 days.
      traces: { enabled: true, headSamplingRate: 1 },
    },
    // The day this step was created, in UTC. Node.js compatibility is on by
    // default from 2026-08-04, so this step sets no compatibility flags.
    compatibilityDate: "2026-12-23",
    entrypoint,
    // Everything the Worker reads from `env`. There is no DATABASE_URL: the
    // Worker reaches Neon only through the Hyperdrive bindings below.
    env: {
      // The one secret: it signs sessions and encrypts the token-signing keys
      // stored in D1. Only its name is here. You set the deployed value in
      // your own terminal with `npx cf workers secrets update BETTER_AUTH_SECRET`;
      // locally it comes from .dev.vars.
      BETTER_AUTH_SECRET: bindings.secret(),
      // Step 16: seals the confirmations that destructive tools ask for
      // (src/security/confirm.ts): an HMAC key of at least 32 random bytes.
      // Set the deployed value yourself:
      //   npx cf workers secrets update REQUEST_STATE_KEY
      // locally it comes from .dev.vars. Rotating it voids any confirmation
      // still in flight (they last 5 minutes), nothing else.
      REQUEST_STATE_KEY: bindings.secret(),

      // Public settings (not secrets: both URLs appear in the discovery
      // metadata). Local or live, by mode (above).
      // This Worker's origin. Better Auth builds every URL it publishes from it.
      BETTER_AUTH_URL: bindings.text(mode === "development" ? LOCAL_ORIGIN : LIVE_ORIGIN),
      // The MCP endpoint that access tokens are issued for (their audience).
      MCP_RESOURCE_URL: bindings.text(`${mode === "development" ? LOCAL_ORIGIN : LIVE_ORIGIN}/mcp`),

      // Better Auth's database: users, sessions, signing keys, OAuth clients
      // and tokens, companies and members. Auth data only; business data is in
      // Neon. Created with: npx cf d1 create --name learn-mcp-step-17-auth
      // Each step has its own auth database: Better Auth encrypts the
      // token-signing keys it stores here with BETTER_AUTH_SECRET, so a
      // database can only be shared by Workers with the same secret, and
      // nothing done in step 10 can then break step 9 while it is graded.
      // The schema comes from migrations/ (generated from src/auth/options.ts)
      // and is applied with `npm run auth:migrate:local`, then
      // `npm run auth:migrate:remote`. `cf d1 migrations apply` takes an ID,
      // not a name or binding, so scripts/auth-migrate.ts reads the ID from
      // this block: it is written here only, not again in package.json.
      // Don't confuse the two migration folders: migrations/ is D1 (auth), and
      // db/migrations/ is Neon (sales), applied with `npm run db:migrate`.
      // `cf dev` and the tests use a local copy of D1, not this database.
      AUTH_DB: bindings.d1({
        name: "learn-mcp-step-17-auth",
        id: "1b3175aa-4bd1-4b98-8380-ece2d85961eb",
      }),

      // Neon, through Cloudflare Hyperdrive: a pool of connections to the
      // step-17 branch (production), kept open near the database. Hyperdrive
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
      // Locally, `npm run dev` and the tests use your step-17-dev branch
      // instead, from CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
      // in .dev.vars.
      HYPERDRIVE: bindings.hyperdrive({
        id: "3fd58e9b643c43679a22dc1a9141ab48", // learn-mcp-step-17 (third Cloudflare account)
      }),
      // A dedicated database, for the one enterprise company whose row in the
      // tenants table names this binding (src/db/router.ts). Same role, same
      // migrations, caching off. Created the same way, named
      // learn-mcp-step-17-retailer.
      HYPERDRIVE_RETAILER: bindings.hyperdrive({
        id: "552880d8f9c74fa4890d947d2186e2c2", // learn-mcp-step-17-retailer (third Cloudflare account)
      }),

      // A cache of each company's settings (src/tenant/settings.ts). Every key
      // is built with tenantKey(), so it starts with the company. Neon has the
      // originals. Created with:
      //   npx cf kv namespaces create --title learn-mcp-step-17-settings
      SETTINGS: bindings.kv({
        id: "d25ac0ab05cb43a49409decf51c4530f",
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

      // Step 11: one UserState Durable Object per signed-in user, holding their
      // draft order and rate-limit count (src/state/user-state.ts). The class
      // lives in this same Worker, exported below; the binding names it by
      // this Worker's name. Code reaches it only through userState(ctx) in
      // src/state/user-state-client.ts, which names the object from the
      // verified company and user.
      USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-17", exportName: "UserState" }),

      // Step 12: the PRODUCER side of the import queue. bulk_import_orders
      // sends each batch of CSV rows here (env.ORDER_IMPORTS.sendBatch), typed
      // by the message schema in src/imports/messages.ts. Created with:
      //   npx cf queues create --queue-name learn-mcp-step-17-order-imports
      // The step number in the name matters: a queue has ONE consumer, so a
      // later step that copied this config with the same name would take this
      // step's messages.
      ORDER_IMPORTS: bindings.queue<OrderImportMessage>({ name: "learn-mcp-step-17-order-imports" }),

      // Step 13: the sales report Workflow (src/reports/workflow.ts), declared
      // under `exports` below. The tools start a run with
      // env.SALES_REPORT.create(), check it with get(id).status() and send it
      // the approval with get(id).sendEvent(). The binding names this same
      // Worker, like USER_STATE; the tests use it to drive runs step by step.
      // The name must match the export's, and carries the step number so a
      // later step's Workflow is a different one.
      // Step 15: the PRODUCER side of the events queue. After an order (or an
      // import batch) commits, its events go here (src/events/outbox.ts,
      // publishEvents), and the relay re-sends any that never made it.
      // Created with:
      //   npx cf queues create --queue-name learn-mcp-step-17-events
      EVENT_QUEUE: bindings.queue<EventMessage>({ name: "learn-mcp-step-17-events" }),

      SALES_REPORT: bindings.workflow({
        name: "learn-mcp-step-17-sales-report",
        worker: "learn-mcp-step-17",
        exportName: "SalesReportWorkflow",
      }),
    },
    // Step 12: the CONSUMER side. This same Worker's queue() handler
    // (src/index.ts, then src/imports/consumer.ts) receives the messages.
    triggers: [
      triggers.queue({
        name: "learn-mcp-step-17-order-imports",
        // Up to 10 messages (500 rows) per call, or whatever arrived within
        // 5 seconds: few enough that one call stays well inside a Worker's
        // time limits, enough to save trips. (The defaults, written out.)
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        // 3 retries, so 4 deliveries in all, then the dead-letter queue. The
        // consumer asks for 30 s, 60 s, then 120 s between them (msg.retry),
        // long enough for a sleeping Neon compute to wake or a blip to pass;
        // retryDelay is the wait when it doesn't say (a whole batch failing).
        maxRetries: 3,
        retryDelay: 30,
        // At most 5 consumer calls at once. Cloudflare's docs suggest leaving
        // this unset (autoscaling), but each call holds Neon connections
        // through Hyperdrive, and a free Neon compute is small: a cap keeps a
        // big import from crowding out the people using the chat.
        maxConcurrency: 5,
        // Where a message goes after its last retry, instead of being deleted.
        deadLetterQueue: "learn-mcp-step-17-order-imports-dlq",
      }),
      // The dead-letter queue has its own consumer, so an import whose
      // messages ran out of retries still finishes: their rows are recorded
      // as failed. With no consumer, Cloudflare would delete its messages
      // after 24 hours on the Free plan, and the import would wait forever.
      triggers.queue({
        name: "learn-mcp-step-17-order-imports-dlq",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        retryDelay: 60,
      }),
      // Step 15: the CONSUMER of the events queue (src/events/delivery.ts):
      // delivers each event to its company's webhook subscribers. Small
      // batches, because each event can mean several POSTs of up to 5 s.
      triggers.queue({
        name: "learn-mcp-step-17-events",
        maxBatchSize: 5,
        maxBatchTimeout: 2,
        // 4 retries (5 tries) at 30, 60, 120 and 240 s (msg.retry): about 7.5
        // minutes in all, inside the 10 to 15 the Events extension suggests.
        maxRetries: 4,
        retryDelay: 30,
        maxConcurrency: 5,
        deadLetterQueue: "learn-mcp-step-17-events-dlq",
      }),
      // An event that ran out of tries: marked published, so the relay
      // doesn't send it round again. It stays in the outbox for polling.
      triggers.queue({
        name: "learn-mcp-step-17-events-dlq",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        retryDelay: 60,
      }),
      // Step 15: the outbox relay (src/events/relay.ts), at minute 17 of every
      // hour: off the hour, when many jobs run. Once an hour, not every
      // minute, so Neon's compute can sleep between runs.
      triggers.scheduled({ schedule: "17 * * * *" }),
    ],
    // Classes the Worker exports. Declaring UserState as a Durable Object
    // with SQLite storage stands in for Wrangler's `migrations` list: the
    // CLI works out the migration on deploy. SQLite is the only backend on
    // the Workers Free plan, and the one Cloudflare recommends for new classes.
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      // Step 13: the class that builds year-end sales reports, a
      // WorkflowEntrypoint. Cloudflare creates the Workflow on deploy; its
      // runs keep their saved steps across crashes and redeploys.
      SalesReportWorkflow: exports.workflow({ name: "learn-mcp-step-17-sales-report" }),
    },
  },
}));
