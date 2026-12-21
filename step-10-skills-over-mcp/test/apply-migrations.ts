// Runs before each test file: creates Better Auth's tables in the test copy of
// D1 from the same migrations/ that production uses. Already-applied
// migrations are skipped, so running it more than once is safe.

import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";

// TEST_MIGRATIONS exists only in tests (vitest.config.ts adds it), so it isn't
// part of the Worker's Env type; name its type here instead.
const { TEST_MIGRATIONS } = env as Env & { TEST_MIGRATIONS: D1Migration[] };

await applyD1Migrations(env.AUTH_DB, TEST_MIGRATIONS);
