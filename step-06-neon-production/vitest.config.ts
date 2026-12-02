import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The Neon tests connect to a real database: your step-05-dev branch, from
// DATABASE_URL in .dev.vars (or TEST_DATABASE_URL, if you set one, to test
// against another branch). Read in Node here, because the test Worker can't
// read files. Nothing else from .dev.vars is used by the tests.
const devVarsPath = `${import.meta.dirname}/.dev.vars`;
const devVars = existsSync(devVarsPath) ? parseEnv(readFileSync(devVarsPath, "utf8")) : {};
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? devVars.DATABASE_URL ?? "";

// Runs the tests inside the Workers runtime (workerd), using the same
// wrangler.jsonc as `wrangler dev` and `wrangler deploy`.
export default defineConfig(async () => {
  // Read the D1 migrations here, in Node (the test Worker can't read files),
  // and hand them to the tests as a binding. test/apply-migrations.ts then
  // applies them, so the tests run against the same schema as production.
  const migrations = await readD1Migrations(`${import.meta.dirname}/migrations`);

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test-only values, so tests never depend on your .dev.vars or the
            // production URLs in wrangler.jsonc. This "secret" protects nothing.
            BETTER_AUTH_SECRET: "test-only-secret-at-least-32-characters-long",
            BETTER_AUTH_URL: "http://localhost:8787",
            MCP_RESOURCE_URL: "http://localhost:8787/mcp",
            DATABASE_URL: TEST_DATABASE_URL,
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
    },
  };
});
