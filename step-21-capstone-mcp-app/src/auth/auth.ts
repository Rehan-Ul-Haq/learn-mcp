// The Worker's Better Auth instance: our OAuth authorization server.
//
// Built on the first request, then reused by every request this copy of the
// Worker handles. Not built at module level: Better Auth writes to D1 when it
// starts (it records our MCP resource), and Workers allow no I/O until a
// request arrives. Reusing it is safe because it holds no user data: every
// user, session, client and token lives in D1, so any copy of the Worker can
// answer any request.

import { env, waitUntil } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { companyRules } from "./companies";
import { authOptions } from "./options";

// Better Auth signs sessions and encrypts our token-signing keys with this
// secret. If it is missing, Better Auth quietly falls back to a default
// secret that is printed in its public source code (it only refuses when
// NODE_ENV is "production", which a Worker doesn't set). Anyone could then
// forge a session. So we refuse to start instead: every request fails with a
// 500 until the secret is set, which is far better than running unprotected.
const MIN_SECRET_LENGTH = 32;
const BETTER_AUTH_DEFAULT_SECRET = "better-auth-secret-12345678901234567890";

export function requireStrongSecret(secret: string | undefined): string {
  if (!secret || secret === BETTER_AUTH_DEFAULT_SECRET || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `BETTER_AUTH_SECRET is missing or too weak (it needs at least ${MIN_SECRET_LENGTH} random characters). ` +
        "Make one with `openssl rand -base64 32`, then run `npx cf workers secrets update BETTER_AUTH_SECRET` in your own terminal " +
        "(or put it in .dev.vars for local development).",
    );
  }
  return secret;
}

function createAuth() {
  const auth = betterAuth({
    // D1 is Better Auth's database. Better Auth recognises the binding and
    // talks to it through its built-in D1 dialect; no driver or pool needed.
    database: env.AUTH_DB,

    ...authOptions(
      {
        baseURL: env.BETTER_AUTH_URL,
        secret: requireStrongSecret(env.BETTER_AUTH_SECRET),
        resource: env.MCP_RESOURCE_URL,
        fetchClientMetadataResource,
      },
      companyRules(env.AUTH_DB, async (input): Promise<void> => {
        // No request headers, so Better Auth treats this as a server action
        // creating the company for `userId`, who becomes its manager.
        await auth.api.createOrganization({ body: input });
      }),
    ),

    advanced: {
      // Behind Cloudflare, the visitor's real IP is in this header. Cloudflare
      // sets it on every request, overwriting anything the visitor sent, so it
      // can be trusted. Better Auth uses it for rate limiting (options.ts) and
      // stores it on the session.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      // Lets Better Auth finish small jobs (like cleanup) after the response
      // is sent, instead of making the user wait.
      backgroundTasks: { handler: waitUntil },
    },
  });
  return auth;
}

let instance: ReturnType<typeof createAuth> | undefined;

export function getAuth() {
  instance ??= createAuth();
  return instance;
}
