import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The Neon tests connect to a real database: your step-20-dev branch, never
// production. Read in Node here, because the test Worker can't read files.
// From .dev.vars (or the environment, which wins, to test another branch):
//   CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE  the connector
//     (stockroom_app). The HYPERDRIVE binding points at it, so the code under
//     test connects exactly as the deployed Worker does, minus the pool.
//   DATABASE_URL  the owner. Passed only as TEST_OWNER_DATABASE_URL, for tests
//     that check the schema itself or look at every company's rows. Nothing
//     in src/ reads it.
const devVarsPath = `${import.meta.dirname}/.dev.vars`;
const devVars = existsSync(devVarsPath) ? parseEnv(readFileSync(devVarsPath, "utf8")) : {};
const HYPERDRIVE_VAR = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
const TEST_CONNECTOR_URL = process.env[HYPERDRIVE_VAR] ?? devVars[HYPERDRIVE_VAR] ?? "";
const TEST_OWNER_DATABASE_URL = process.env.DATABASE_URL ?? devVars.DATABASE_URL ?? "";

// Step 17: the suite in two halves (npm test runs both).
//   npm run test:unit         one function at a time. No Neon and no secrets, so
//                             it takes seconds, and CI can run it anywhere.
//   npm run test:integration  everything else: mostly real sign-ins and MCP
//                             calls, against your step-20-dev branches.
// A new test file counts as integration until it is listed here.
const UNIT_TESTS = [
  "auth-schema", "company-usage", "config", "dashboard-numbers", "db-url", "embeddings", "evals", "event-definitions", "import-csv", "migrations", "redirect-matches",
  "report-task-mapping", "security-md", "tenant-names", "untrusted", "user-state", "webhook", "widget-library", "widget-logic",
].map((name) => `test/${name}.test.ts`);
const ALL_TESTS = ["test/**/*.test.ts", "tests/**/*.test.ts"];
const SUITE = process.env.TEST_SUITE ?? "all";
if (!["all", "unit", "integration"].includes(SUITE)) throw new Error(`TEST_SUITE is "${SUITE}": use unit or integration.`);

// The local Workers runtime reads the HYPERDRIVE binding's local database from
// this variable, and refuses to start without one. A placeholder keeps the tests that don't
// touch Neon running when .dev.vars has no connector string yet; the Neon
// tests then fail with a clear message (test/helpers/db.ts).
const MISSING = "postgresql://missing:missing@127.0.0.1:9/missing";
// The unit half never gets the real strings, so a test listed there by mistake
// fails instead of quietly using a database.
process.env[HYPERDRIVE_VAR] = (SUITE !== "unit" && TEST_CONNECTOR_URL) || MISSING;
// The same for the enterprise company's own database.
const RETAILER_VAR = `${HYPERDRIVE_VAR}_RETAILER`;
process.env[RETAILER_VAR] = (SUITE !== "unit" && (process.env[RETAILER_VAR] || devVars[RETAILER_VAR])) || MISSING;

// Runs the tests inside the Workers runtime (workerd), using the same
// cloudflare.config.ts as `cf dev` and `cf deploy`.
export default defineConfig(async () => {
  // Read the D1 migrations here, in Node (the test Worker can't read files),
  // and hand them to the tests as a binding. test/apply-migrations.ts then
  // applies them, so the tests run against the same schema as production.
  const migrations = await readD1Migrations(`${import.meta.dirname}/migrations`);

  return {
    plugins: [
      cloudflareTest({
        // Read the Worker's name, date and bindings from cloudflare.config.ts.
        config: true,
        // No binding reaches Cloudflare: Workers AI is never called, so the
        // tests need no network to Cloudflare and no login. Embeddings come
        // from the test embedder instead (EMBEDDINGS below).
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test-only values, so tests never depend on your .dev.vars or the
            // production URLs in cloudflare.config.ts. This "secret" protects nothing.
            BETTER_AUTH_SECRET: "test-only-secret-at-least-32-characters-long",
            // Step 16: the confirmation seal's key (src/security/confirm.ts).
            REQUEST_STATE_KEY: "test-only-request-state-key-of-at-least-32-bytes",
            // Step 20: made up. No test calls Stripe: test/helpers/stripe.ts answers instead.
            STRIPE_SECRET_KEY: "sk_test_fake",
            STRIPE_WEBHOOK_SECRET: "whsec_test_only",
            BETTER_AUTH_URL: "http://localhost:8787",
            MCP_RESOURCE_URL: "http://localhost:8787/mcp",
            EMBEDDINGS: "test",
            TEST_OWNER_DATABASE_URL: SUITE === "unit" ? "" : TEST_OWNER_DATABASE_URL,
          },
        },
      }),
    ],
    test: {
      include: SUITE === "unit" ? UNIT_TESTS : ALL_TESTS,
      exclude: ["**/node_modules/**", ...(SUITE === "integration" ? UNIT_TESTS : [])],
      setupFiles: ["./test/apply-migrations.ts"],
      // Many tests open real connections to Neon, at a second or two each from
      // far away. Vitest's default of 5 seconds fails them on a slow moment.
      testTimeout: 30_000,
      // Step 16: every tool call now writes an audit row too (src/security/audit.ts),
      // so each test file opens more connections to Neon. Locally they go
      // straight to Neon, without Hyperdrive's pool, and eight files at once
      // (one per core) made some connections time out. Four at a time keeps
      // the suite reliable on a cold Neon compute, at the cost of speed.
      maxWorkers: 4,
    },
  };
});
