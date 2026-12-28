import { bindings, defineConfig, exports } from "cf/config";
// The Worker's entry point. Importing it this way (instead of giving its path
// as a string) lets `cf workers types` work out the Worker's exports.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// This step's Cloudflare configuration, read by the Cloudflare CLI (`cf dev`,
// `cf build`, `cf deploy`), by Cloudflare's Vite plugin (vite.config.ts) and
// by the tests (vitest.config.ts).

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
  hyperdrive: string; // Neon: everything else
  // Two counters for the rate limits. Any whole numbers, but no two alike in
  // this Cloudflare account, or two servers would share one count.
  readLimiter: string;
  writeLimiter: string;
  // Who the reminder emails come from, or null: email off. Reminders then show in
  // the app only. To switch email on, write an address here whose domain has
  // Email Sending switched on in this Cloudflare account, and deploy.
  reminderFrom: string | null;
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
    // A placeholder is a resource that doesn't exist yet: a deploy fails until
    // it is real.
    case "production": {
      const worker = "learn-mcp-step-21";
      const domain = null;
      return {
        worker,
        domain,
        origin: originOf(worker, domain),
        authDb: "ae959750-0308-45d2-93ea-601b797fcf6d",
        hyperdrive: "REPLACE_WITH_PRODUCTION_HYPERDRIVE_ID",
        readLimiter: "2111",
        writeLimiter: "2112",
        reminderFrom: null,
      };
    }
    // Not created yet either: a staging deploy fails until these are real.
    case "staging": {
      const worker = "learn-mcp-step-21-staging";
      const domain = null;
      return {
        worker,
        domain,
        origin: originOf(worker, domain),
        authDb: "REPLACE_WITH_STAGING_D1_ID",
        hyperdrive: "REPLACE_WITH_STAGING_HYPERDRIVE_ID",
        readLimiter: "2121",
        writeLimiter: "2122",
        reminderFrom: null,
      };
    }
    // Dev runs on my computer and is never deployed. Its D1 is a local copy,
    // and Neon comes from .dev.vars. The IDs only name the local copies:
    // nothing in the account has them, so dev can't reach a deployed database.
    case "development":
    case "test":
    case undefined: { // commands that evaluate this file without a mode
      return {
        worker: "learn-mcp-step-21-dev",
        domain: null,
        origin: "http://localhost:5173",
        authDb: "00000000-0000-4000-8000-000000000021",
        hyperdrive: "00000000000000000000000000000021",
        readLimiter: "2131",
        writeLimiter: "2132",
        reminderFrom: "reminders@stockroom.example", // nothing is sent from my computer
      };
    }
    default:
      throw new Error(`Unknown mode "${mode}". Use development, staging or production.`);
  }
}

export default defineConfig(({ mode }) => {
  const environment = environmentFor(mode);
  const orderReminders = `${environment.worker}-order-reminders`;
  return {
  // Steps 20 and 21 deploy to my fourth Cloudflare account: each of the first three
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
    // Workers Logs and traces.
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
    compatibilityDate: "2026-12-27",
    entrypoint,
    // Everything the Worker reads from `env`. There is no DATABASE_URL: the
    // Worker reaches Neon only through the Hyperdrive binding below.
    env: {
      // Signs sessions and encrypts the token-signing keys stored in D1. Only
      // its name is here, and every environment has its own value. The first deploy uploads it from a file outside the repo
      // (--secrets-file); later deploys keep it. To change it, in your own
      // terminal: npx cf workers secrets update BETTER_AUTH_SECRET --worker <name>
      // Locally it comes from .dev.vars.
      BETTER_AUTH_SECRET: bindings.secret(),
      // Seals the confirmations that destructive tools ask for
      // (src/security/confirm.ts): an HMAC key of at least 32 random bytes.
      // Set the same way as the secret above. Rotating it voids any confirmation
      // still in flight (they last 5 minutes), nothing else.
      REQUEST_STATE_KEY: bindings.secret(),

      // Public settings (not secrets: both URLs appear in the discovery
      // metadata), by environment (above). `cf dev` doesn't take these from
      // .dev.vars; the tests set their own, in vitest.config.ts.
      // This Worker's origin.
      BETTER_AUTH_URL: bindings.text(environment.origin),
      // The MCP endpoint that access tokens are issued for (their audience).
      MCP_RESOURCE_URL: bindings.text(`${environment.origin}/mcp`),
      // Which environment this is: the server's name, as clients see it.
      WORKER_NAME: bindings.text(environment.worker),

      // Better Auth's database: users, sessions, signing keys, OAuth clients
      // and tokens, companies and members. Auth data only; business data is in
      // Neon. Created with: npx cf d1 create --name <worker>-auth
      // Each environment has its own: Better Auth encrypts the token-signing
      // keys it stores here with BETTER_AUTH_SECRET, so a database can only be
      // shared by Workers with the same secret.
      // The schema comes from migrations/ (generated from src/auth/options.ts)
      // and is applied with `npm run auth:migrate:local`, then :staging, then
      // :production. `cf d1 migrations apply` takes an ID, not a name or
      // binding, so scripts/auth-migrate.ts reads it from the switch above.
      // Don't confuse the two migration folders: migrations/ is D1 (auth), and
      // db/migrations/ is Neon (the inventory), applied with `npm run db:migrate`.
      // `cf dev` and the tests use a local copy of D1, not this database.
      AUTH_DB: bindings.d1({
        name: `${environment.worker}-auth`,
        id: environment.authDb,
      }),

      // Neon, through Cloudflare Hyperdrive: a pool of connections to the
      // environment's own branch (step-21-staging or step-21), kept open near
      // the database. Hyperdrive connects as the connector role stockroom_app
      // (db/migrations/0001_connector_role.sql), which has only the rights the
      // tools need, can't change the schema and can't bypass row-level security.
      // The owner role (neondb_owner) only runs migrations, from your computer.
      // Created by you, in your own terminal, because the request holds the
      // role's password (docs/cloudflare-cli-with-your-agent.md):
      //   npx cf hyperdrive create --body "$(cat hyperdrive.json)"
      // Query caching is OFF on purpose: a cache keys on the SQL and its
      // parameters, and never sees the company set with set_config, so it
      // could hand one company another company's cached rows (book lesson 19.9).
      // The code reads it as env.HYPERDRIVE.connectionString (src/db/client.ts).
      // Locally, `npm run dev` and the tests use your step-21-dev branch
      // instead, from CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
      // in .dev.vars.
      HYPERDRIVE: bindings.hyperdrive({
        id: environment.hyperdrive, // named like the Worker
      }),

      // Rate limits per user a minute (src/security/rate-limit.ts, which has the
      // same numbers for its messages). Counted in each Cloudflare location, so
      // approximate: they stop a script in a loop, and no rule depends on them.
      READ_LIMITER: bindings.rateLimit({ namespace: environment.readLimiter, simple: { limit: 120, period: 60 } }),
      WRITE_LIMITER: bindings.rateLimit({ namespace: environment.writeLimiter, simple: { limit: 20, period: 60 } }),

      // One Workflow run per purchase order: it reminds the managers by email
      // when an order waits too long (src/reminders/). The tools start a run with
      // create() and wake it with get(id).sendEvent(). The class is declared
      // under `exports` below, with the same name.
      ORDER_REMINDERS: bindings.workflow({ name: orderReminders, worker: environment.worker, exportName: "OrderReminders" }),
      // Cloudflare Email Service. This Worker can send from this one address
      // only. With email off it gets neither binding. On the free plan, email reaches only the addresses verified in this
      // account. `cf dev` and the tests write the email to a local file.
      ...(environment.reminderFrom === null
        ? {}
        : {
            EMAIL: bindings.sendEmail({ allowedSenderAddresses: [environment.reminderFrom] }),
            REMINDER_FROM: bindings.text(environment.reminderFrom),
          }),
    },
    exports: {
      OrderReminders: exports.workflow({ name: orderReminders }),
    },
  },
  };
});
