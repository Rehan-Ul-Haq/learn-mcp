import { bindings, defineConfig, exports, triggers } from "cf/config";
import type { EventMessage } from "./src/events/outbox.ts";
import type { OrderImportMessage } from "./src/imports/messages.ts";
// The Worker's entry point. Importing it this way (instead of giving its path
// as a string) lets `cf workers types` work out the Worker's exports.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// This step's Cloudflare configuration, read by the Cloudflare CLI (`cf dev`,
// `cf build`, `cf deploy`), by Cloudflare's Vite plugin (vite.config.ts) and
// by the tests (vitest.config.ts). It replaces step 7's wrangler.jsonc.

// Where a deployed Worker is reached: its custom domain once it has one,
// otherwise its address under my account's workers.dev subdomain.
const originOf = (worker: string, domain: string | null) =>
  domain === null ? `https://${worker}.mmrhaq.workers.dev` : `https://${domain}`;

// One environment: what differs between dev, staging and production. Everything
// below the switch is the same for all of them.
interface Environment {
  worker: string;
  // Where the server runs. Better Auth builds every URL it publishes from it,
  // and access tokens are issued for it.
  origin: string;
  // A custom domain, once one is active on this Cloudflare account. Filling it
  // in moves the server there and closes the workers.dev address, so there is
  // only ever one way in. Everyone then reconnects: the address is part of
  // every access token.
  domain: string | null;
  authDb: string; // D1: sign-in data
  settingsKv: string; // KV: company settings
  hyperdrive: string; // Neon, the shared database
  hyperdriveRetailer: string; // Neon, the enterprise company's own database
}

// The mode chooses the environment: `cf deploy --mode staging`, and so on (the
// npm scripts pass it). Without --mode, `cf dev` uses "development", the tests
// use "test", and `cf build` and `cf deploy` use "production".
//
// Staging and production share no resource, so a mistake in one can't reach the
// other: scripts/check-environments.ts builds both and compares them. IDs are
// not secrets, and they are written here only. The scripts read them from this
// switch (scripts/environment.ts), so keep one `name: "value"` per line.
function environmentFor(mode: string | undefined): Environment {
  switch (mode) {
    case "production": {
      const worker = "learn-mcp-step-20";
      const domain = null;
      return {
        worker,
        domain,
        origin: originOf(worker, domain),
        authDb: "7e79b65a-f507-44af-a037-73607e4637f2",
        settingsKv: "a264ae3812b74d24a28d5d8d8b206bc5",
        hyperdrive: "bf4b0a0def58400e91dce1e1ee95dfde",
        hyperdriveRetailer: "219e87d9ce4e453cb535687e900853b4",
      };
    }
    // Not created in step 20, which is dev and production only, like step 19.
    // The placeholders keep the setup ready, and a staging deploy fails until
    // they're real.
    case "staging": {
      const worker = "learn-mcp-step-20-staging";
      const domain = null;
      return {
        worker,
        domain,
        origin: originOf(worker, domain),
        authDb: "REPLACE_WITH_STAGING_D1_ID",
        settingsKv: "REPLACE_WITH_STAGING_KV_ID",
        hyperdrive: "REPLACE_WITH_STAGING_HYPERDRIVE_ID",
        hyperdriveRetailer: "REPLACE_WITH_STAGING_HYPERDRIVE_RETAILER_ID",
      };
    }
    // Dev runs on my computer and is never deployed. Its D1, KV, queues,
    // Workflow and Durable Objects are local copies, and Neon comes from
    // .dev.vars. The IDs only name the local copies: nothing in the account
    // has them, so dev can't reach a deployed database by mistake.
    case "development":
    case "test":
    case undefined: { // commands that evaluate this file without a mode
      return {
        worker: "learn-mcp-step-20-dev",
        domain: null,
        origin: "http://localhost:5173",
        authDb: "00000000-0000-4000-8000-000000000020",
        settingsKv: "00000000000000000000000000000020",
        hyperdrive: "00000000000000000000000000000020",
        hyperdriveRetailer: "00000000000000000000000000000120",
      };
    }
    default:
      throw new Error(`Unknown mode "${mode}". Use development, staging or production.`);
  }
}

export default defineConfig(({ mode }) => {
  const environment = environmentFor(mode);
  // The code works out the same names in src/names.ts. This file can't import
  // it: `cf dev` refuses to serve the Worker a file the config uses, so any
  // value import from src/ here breaks `npm run dev` (types are fine).
  const names = {
    importQueue: `${environment.worker}-order-imports`,
    importDeadLetters: `${environment.worker}-order-imports-dlq`,
    eventQueue: `${environment.worker}-events`,
    eventDeadLetters: `${environment.worker}-events-dlq`,
    salesReportWorkflow: `${environment.worker}-sales-report`,
  };
  return {
  // Step 20 deploys to my fourth Cloudflare account: each of the first three
  // reached the free plan's limit of 10 Hyperdrive configs (at steps 10, 15
  // and 19), because every step from 7 on needs two. Naming it here
  // makes a deploy from any other account fail, so this step can never land
  // next to the steps waiting to be graded. An account ID isn't a secret; it
  // can't be used without a login.
  accountId: "22eb3086b616a72a62c67bd62311984d",
  worker: {
    // Each step deploys as its own Worker, so earlier steps stay live while they are graded.
    // Each environment is a Worker of its own too, because its name differs.
    name: environment.worker,
    // One way in: the custom domain if there is one, else workers.dev.
    domains: environment.domain === null ? [] : [environment.domain],
    workersDev: environment.domain === null,
    // No public address for a version that hasn't been released.
    previewUrls: false,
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
    compatibilityDate: "2026-12-26",
    entrypoint,
    // Everything the Worker reads from `env`. There is no DATABASE_URL: the
    // Worker reaches Neon only through the Hyperdrive bindings below.
    env: {
      // The one secret: it signs sessions and encrypts the token-signing keys
      // stored in D1. Only its name is here, and every environment has its own
      // value. The first deploy uploads it from a file outside the repo
      // (--secrets-file); later deploys keep it. To change it, in your own
      // terminal: npx cf workers secrets update BETTER_AUTH_SECRET --worker <name>
      // Locally it comes from .dev.vars.
      BETTER_AUTH_SECRET: bindings.secret(),
      // Step 16: seals the confirmations that destructive tools ask for
      // (src/security/confirm.ts): an HMAC key of at least 32 random bytes.
      // Set the same way as the secret above. Rotating it voids any confirmation
      // still in flight (they last 5 minutes), nothing else.
      REQUEST_STATE_KEY: bindings.secret(),
      // Step 20: Stripe, in test mode only. Read only by src/billing/stripe.ts,
      // which refuses a live key. The first calls Stripe's API; the second
      // proves that a webhook came from Stripe. Set the same way as the others.
      STRIPE_SECRET_KEY: bindings.secret(),
      STRIPE_WEBHOOK_SECRET: bindings.secret(),

      // Public settings (not secrets: both URLs appear in the discovery
      // metadata), by environment (above). `cf dev` doesn't take these from
      // .dev.vars; the tests set their own, in vitest.config.ts.
      // This Worker's origin.
      BETTER_AUTH_URL: bindings.text(environment.origin),
      // The MCP endpoint that access tokens are issued for (their audience).
      MCP_RESOURCE_URL: bindings.text(`${environment.origin}/mcp`),
      // Step 18: which environment this is. The Worker works out its queue
      // names from it (src/names.ts), and gives it to clients as its name.
      WORKER_NAME: bindings.text(environment.worker),

      // Better Auth's database: users, sessions, signing keys, OAuth clients
      // and tokens, companies and members. Auth data only; business data is in
      // Neon. Created with: npx cf d1 create --name <worker>-auth
      // Each step has its own auth database: Better Auth encrypts the
      // token-signing keys it stores here with BETTER_AUTH_SECRET, so a
      // database can only be shared by Workers with the same secret, and
      // nothing done in step 10 can then break step 9 while it is graded.
      // The schema comes from migrations/ (generated from src/auth/options.ts)
      // and is applied with `npm run auth:migrate:local`, then :staging, then
      // :production. `cf d1 migrations apply` takes an ID, not a name or
      // binding, so scripts/auth-migrate.ts reads it from the switch above.
      // Don't confuse the two migration folders: migrations/ is D1 (auth), and
      // db/migrations/ is Neon (sales), applied with `npm run db:migrate`.
      // `cf dev` and the tests use a local copy of D1, not this database.
      AUTH_DB: bindings.d1({
        name: `${environment.worker}-auth`,
        id: environment.authDb,
      }),

      // Neon, through Cloudflare Hyperdrive: a pool of connections to the
      // environment's own branch (step-20-staging or step-20), kept open near
      // the database. Hyperdrive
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
      // Locally, `npm run dev` and the tests use your step-20-dev branch
      // instead, from CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
      // in .dev.vars.
      HYPERDRIVE: bindings.hyperdrive({
        id: environment.hyperdrive, // named like the Worker
      }),
      // A dedicated database, for the one enterprise company whose row in the
      // tenants table names this binding (src/db/router.ts). Same role, same
      // migrations, caching off. Created the same way, named <worker>-retailer.
      HYPERDRIVE_RETAILER: bindings.hyperdrive({
        id: environment.hyperdriveRetailer,
      }),

      // A cache of each company's settings (src/tenant/settings.ts). Every key
      // is built with tenantKey(), so it starts with the company. Neon has the
      // originals. Created with:
      //   npx cf kv namespaces create --title <worker>-settings
      SETTINGS: bindings.kv({
        id: environment.settingsKv,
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
      USER_STATE: bindings.durableObject({ worker: environment.worker, exportName: "UserState" }),

      // Step 20: one CompanyUsage Durable Object per company, counting what it
      // has used of its plan this month (src/state/company-usage.ts). Reached
      // only through companyUsage(ctx) in src/state/company-usage-client.ts.
      COMPANY_USAGE: bindings.durableObject({ worker: environment.worker, exportName: "CompanyUsage" }),

      // Step 12: the PRODUCER side of the import queue. bulk_import_orders
      // sends each batch of CSV rows here (env.ORDER_IMPORTS.sendBatch), typed
      // by the message schema in src/imports/messages.ts. Created with:
      //   npx cf queues create --queue-name <worker>-order-imports
      // The Worker's name in it matters: a queue has ONE consumer, so staging
      // or a later step with the same queue name would take these messages.
      ORDER_IMPORTS: bindings.queue<OrderImportMessage>({ name: names.importQueue }),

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
      //   npx cf queues create --queue-name <worker>-events
      EVENT_QUEUE: bindings.queue<EventMessage>({ name: names.eventQueue }),

      SALES_REPORT: bindings.workflow({
        name: names.salesReportWorkflow,
        worker: environment.worker,
        exportName: "SalesReportWorkflow",
      }),
    },
    // Step 12: the CONSUMER side. This same Worker's queue() handler
    // (src/index.ts, then src/imports/consumer.ts) receives the messages.
    triggers: [
      triggers.queue({
        name: names.importQueue,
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
        deadLetterQueue: names.importDeadLetters,
      }),
      // The dead-letter queue has its own consumer, so an import whose
      // messages ran out of retries still finishes: their rows are recorded
      // as failed. With no consumer, Cloudflare would delete its messages
      // after 24 hours on the Free plan, and the import would wait forever.
      triggers.queue({
        name: names.importDeadLetters,
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        retryDelay: 60,
      }),
      // Step 15: the CONSUMER of the events queue (src/events/delivery.ts):
      // delivers each event to its company's webhook subscribers. Small
      // batches, because each event can mean several POSTs of up to 5 s.
      triggers.queue({
        name: names.eventQueue,
        maxBatchSize: 5,
        maxBatchTimeout: 2,
        // 4 retries (5 tries) at 30, 60, 120 and 240 s (msg.retry): about 7.5
        // minutes in all, inside the 10 to 15 the Events extension suggests.
        maxRetries: 4,
        retryDelay: 30,
        maxConcurrency: 5,
        deadLetterQueue: names.eventDeadLetters,
      }),
      // An event that ran out of tries: marked published, so the relay
      // doesn't send it round again. It stays in the outbox for polling.
      triggers.queue({
        name: names.eventDeadLetters,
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
      CompanyUsage: exports.durableObject({ storage: "sqlite" }), // step 20
      // Step 13: the class that builds year-end sales reports, a
      // WorkflowEntrypoint. Cloudflare creates the Workflow on deploy; its
      // runs keep their saved steps across crashes and redeploys.
      SalesReportWorkflow: exports.workflow({ name: names.salesReportWorkflow }),
    },
  },
  };
});
