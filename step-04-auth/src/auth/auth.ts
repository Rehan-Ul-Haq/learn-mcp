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

function createAuth() {
  const auth = betterAuth({
    // D1 is Better Auth's database. Better Auth recognises the binding and
    // talks to it through its built-in D1 dialect; no driver or pool needed.
    database: env.AUTH_DB,

    ...authOptions(
      {
        baseURL: env.BETTER_AUTH_URL,
        secret: env.BETTER_AUTH_SECRET,
        resource: env.MCP_RESOURCE_URL,
        fetchClientMetadataResource,
      },
      companyRules(env.AUTH_DB, async (input): Promise<void> => {
        // No request headers, so Better Auth treats this as a server action
        // creating the company for `userId`, who becomes its admin.
        await auth.api.createOrganization({ body: input });
      }),
    ),

    advanced: {
      // Behind Cloudflare, the visitor's real IP is in this header. Better
      // Auth uses it for rate limiting and stores it on the session.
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
