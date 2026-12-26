import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Checks that test/apply-migrations.ts gave the test copy of D1 every table
// Better Auth needs for our plugins. If a plugin is added to
// src/auth/options.ts without a new migration, this is where it shows up.
describe("auth database schema", () => {
  it("has Better Auth's tables", async () => {
    const { results } = await env.AUTH_DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    ).all<{ name: string }>();
    const tables = results.map((row) => row.name);

    expect(tables).toEqual(
      expect.arrayContaining([
        // email + password sign-in
        "user", "session", "account", "verification",
        // jwt: the keys that sign access tokens
        "jwks",
        // mcp + cimd: OAuth clients, resources, consents and tokens
        "oauthClient", "oauthResource", "oauthClientResource", "oauthConsent",
        "oauthAccessToken", "oauthRefreshToken", "oauthClientAssertion",
        // organization: companies, members and their roles
        "organization", "member", "invitation",
      ]),
    );
  });
});
