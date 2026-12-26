// Keep first: initialises zod before the MCP SDK and Better Auth use it.
import "./zod-first";
import { requireMcpAuth } from "@better-auth/mcp";
import { isJSONRPCRequest } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { isAccessTokenType } from "./auth/access-token";
import { getAuth } from "./auth/auth";
import { missingMethodScope, STOCKROOM_SCOPES } from "./auth/scopes";
import { acceptInvitePage, consentPage, selectAccountPage, selectCompanyPage, signedInPage, signInPage } from "./auth/pages";
import { ssoSetupAction, ssoSetupPage } from "./auth/sso-setup";
import { billingAction, plansPage, upgradePage } from "./billing/pages";
import { stripeWebhook } from "./billing/webhook";
import { handleEventBatch, handleEventDeadLetters } from "./events/delivery";
import { checkEventsNameHeader } from "./events/extension";
import { relayUnpublished } from "./events/relay";
import { handleQueueBatch } from "./imports/consumer";
import { namesFor } from "./names";
import { createServer } from "./server";
import { resolveTenant, tenantFrom, toAuthInfo, tokenScopes } from "./tenant/context";

// Step 11: the Durable Object class must be exported from the Worker's entry
// module for Cloudflare to run it (cloudflare.config.ts declares it, under
// `exports`). The handler below stays stateless; tools reach a user's object
// through userState(ctx) in src/state/user-state-client.ts.
export { UserState } from "./state/user-state";
// Step 20: counts each company's monthly usage.
export { CompanyUsage } from "./state/company-usage";
// Step 13: the same goes for the Workflow class (declared under `exports` in
// cloudflare.config.ts), which builds year-end sales reports.
export { SalesReportWorkflow } from "./reports/workflow";

// Created once, when the Worker starts. The handler holds no request data:
// it calls createServer() for every request, so each request gets its own
// fresh McpServer, built for the one verified user making that request.
// Any path other than /mcp gets a 404.
const handler = createMcpHandler(
  (request) =>
    createServer({
      // Who is calling: checked by mcpWithAuth() below before this runs, and
      // passed in by the MCP SDK as authInfo.
      ctx: tenantFrom(request.authInfo),
    }),
  {
    route: "/mcp",
    // Browser pages allowed to call /mcp. A request with no Origin header (a
    // server, such as Claude's) always passes; one from a browser page must
    // come from a site on this list, or the handler answers 403 (protection
    // against DNS rebinding). Step 9 found that ChatGPT now makes part of the
    // connection from the user's browser on chatgpt.com: its CORS preflight
    // got "403 Invalid Origin: chatgpt.com" and ChatGPT showed "Failed to
    // fetch" after sign-in. Allowing these sites weakens nothing else: every
    // call still needs a valid access token (no cookies are used), and the
    // company still comes only from that token. Listing them replaces the
    // default list, so localhost (the MCP Inspector) is listed again here.
    allowedOriginHostnames: ["chatgpt.com", "claude.ai", "localhost", "127.0.0.1", "[::1]"],
  },
);

// The sign-in pages Better Auth's authorize step sends people to, plus the
// page where a company admin sets up single sign-on.
const PAGES: Record<string, (request: Request) => Promise<Response>> = {
  "/sign-in": signInPage,
  "/select-account": selectAccountPage,
  "/select-company": selectCompanyPage,
  "/consent": consentPage,
  "/signed-in": signedInPage,
  "/sso-setup": ssoSetupPage,
  "/accept-invite": acceptInvitePage, // the link invite_member gives an admin to send
  "/plans": plansPage, // step 20: the price list, and where an admin pays
};

// The SSO plugin's HTTP endpoints we use: the OIDC callback the company's
// identity provider sends people back to. (Starting SSO sign-in is
// /api/auth/sign-in/sso, outside /sso/.) Everything else under /sso/
// (registering, listing, changing and deleting providers, domain checks, SAML)
// answers 404: admins manage providers only through /sso-setup, where our own
// rules apply, and SAML isn't offered yet. This is a check on the path itself,
// because Better Auth's disabledPaths can't match paths with a provider ID in
// them, such as /sso/saml2/sp/acs/<providerId>.
function isAllowedSsoPath(pathname: string): boolean {
  return /^\/api\/auth\/sso\/callback\/[a-z0-9-]{1,64}$/.test(pathname);
}

// Wrap the handler in an object: the Workers runtime would treat a bare
// function as the default export differently (as a WorkerEntrypoint class).
//
// The return type is written out on purpose. cloudflare.config.ts imports
// this file to learn the Worker's exports, and the Env type is worked out
// from cloudflare.config.ts. Left to infer the return type, TypeScript would
// have to read Env to type this file and read this file to type Env.
export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);

    // Better Auth answers its own API (/api/auth/...) and the discovery
    // documents MCP clients fetch after a 401 (/.well-known/...).
    if (pathname.startsWith("/api/auth/sso/") && !isAllowedSsoPath(pathname)) {
      return new Response("Not Found", { status: 404 });
    }
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      if (isPublicOAuthEndpoint(pathname)) {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
        return withCors(await getAuth().handler(request));
      }
      return getAuth().handler(request);
    }

    const page = PAGES[pathname];
    if (page && request.method === "GET") return page(request);
    const setupAction = /^\/sso-setup\/(register|dns|verify)$/.exec(pathname);
    if (setupAction && request.method === "POST") return ssoSetupAction(request, setupAction[1]);

    // Step 20: payment happens on the web, never in the chat. The first
    // are for a signed-in admin's browser; the last is for Stripe, which has
    // no sign-in and proves itself with a signature (src/billing/webhook.ts).
    const billing = /^\/billing\/(checkout|portal)$/.exec(pathname);
    if (billing && request.method === "POST") return billingAction(request, billing[1]);
    const upgrade = /^\/billing\/checkout\/([0-9a-f-]{36})$/.exec(pathname);
    if (upgrade && request.method === "GET") return upgradePage(request, upgrade[1]);
    if (pathname === "/stripe/webhook" && request.method === "POST") {
      const capped = await capBody(request, MAX_WEBHOOK_BODY_BYTES);
      return capped.ok ? stripeWebhook(capped.request) : new Response("Too large", { status: 413 });
    }

    // The MCP endpoint needs a valid token. A browser's CORS preflight
    // (OPTIONS) never carries one, so it goes straight to the handler, which
    // answers it without running any tool.
    if (pathname === "/mcp" && request.method !== "OPTIONS") {
      // Step 16 (SECURITY.md R8): a size cap before anything reads the body.
      const capped = await capBody(request, MAX_MCP_BODY_BYTES);
      const response = capped.ok ? await mcpWithAuth(capped.request, env) : withCors(tooLarge());
      logRefusal(response);
      return response;
    }

    return handler(request, env, ctx);
  },

  // Step 12: the consumer of both import queues (the import queue and its
  // dead-letter queue), declared under `triggers` in cloudflare.config.ts.
  // Cloudflare calls it with a batch of messages; it acks or retries each one.
  // Step 15 adds the events queue and its dead-letter queue.
  // Step 18: the names depend on the environment (src/names.ts).
  async queue(batch, env): Promise<void> {
    const { eventQueue, eventDeadLetters } = namesFor(env.WORKER_NAME);
    if (batch.queue === eventQueue) return handleEventBatch(batch, env);
    if (batch.queue === eventDeadLetters) return handleEventDeadLetters(batch, env);
    await handleQueueBatch(batch, env);
  },

  // Step 15: the outbox relay, once an hour (cloudflare.config.ts): sends
  // events that committed but were never published. It acts for no person.
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(relayUnpublished(env));
  },
} satisfies ExportedHandler<Env>;

// Checks the bearer token, works out who is calling, then hands the request to
// the MCP handler with that tenant context attached.
//
// Every request is checked in this order, and the first failure answers:
//
//   1. requireMcpAuth (Better Auth): the token's signature against our own
//      signing keys (read in-process, no HTTP call), its issuer (this
//      Worker), its expiry, and that its audience is exactly our MCP endpoint,
//      so a token issued for any other server is refused. No token, or a bad
//      one: 401 with
//        WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp", scope="..."
//      which is how Claude and ChatGPT discover where to sign the user in and
//      which scopes to ask for.
//   2. The token is an access token (typ at+jwt), not another token we
//      signed, such as an ID token: otherwise 401.
//   3. Step 16: a method that isn't a tool (resources/read, skills/*, tasks/*,
//      events/*) needs its scope (src/auth/scopes.ts): otherwise 403
//      insufficient_scope, naming the scope.
//   4. The user is still a member of the token's company, read from D1 now:
//      otherwise 403.
//   5. Inside the MCP handler, the SDK checks each tool's own scope with
//      requireScopes before the tool runs: otherwise 403 insufficient_scope.
//   6. Inside an admin tool, the role read in step 4 must be admin: otherwise
//      the tool answers with an error result the model can explain.
//
// The token itself goes no further than this Worker: no outbound call (CIMD,
// SSO discovery, DNS lookups, webhooks) ever carries it (SECURITY.md R13).
async function mcpWithAuth(request: Request, env: Env): Promise<Response> {
  const metadata = resourceMetadataUrl(env);
  const protectedHandler = requireMcpAuth(
    getAuth(),
    async (verifiedRequest, claims) => {
      // "Bearer <token>" (or "DPoP <token>"): the part after the scheme.
      const token = verifiedRequest.headers.get("authorization")?.split(" ")[1] ?? "";
      // Signed by us, but not an access token (RFC 9068): 401.
      if (!isAccessTokenType(token)) return invalidToken(env, "The token is not an access token.");
      // Step 16: the scope a non-tool method needs, before any database read.
      const missing = await missingScope(verifiedRequest, tokenScopes(claims));
      if (missing) return insufficientScope(missing, metadata);
      const result = await resolveTenant(env.AUTH_DB, claims);
      // Valid token, but no right to act in that company (any more): 403.
      if (!result.ok) return forbidden(result.reason);
      // Step 15: the Events methods' Mcp-Name header, which the SDK doesn't check.
      const mismatch = await checkEventsNameHeader(verifiedRequest);
      if (mismatch) return mismatch;
      return handler.fetch(verifiedRequest, { authInfo: toAuthInfo(result.ctx, token, claims, metadata) });
    },
    {
      resource: env.MCP_RESOURCE_URL,
      // Step 16: the scopes the 401 tells a client to ask for. offline_access
      // gets it a refresh token, so the person isn't asked to sign in again
      // every 15 minutes (the access token's lifetime, src/auth/options.ts).
      challengeScopes: ["offline_access", ...STOCKROOM_SCOPES],
    },
  );

  const response = await protectedHandler(request);
  // The MCP handler adds its own CORS headers; add ours to the 401 and 403
  // answers too, so a browser-based client can read the WWW-Authenticate header.
  return response.status === 401 || response.status === 403 ? withCors(response) : response;
}

// Step 17: a request stopped before any tool ran, which leaves no tool.call
// line. A 401 is also how every new connection starts (the client asks, and is
// told where to sign in), so one is normal and a stream of them isn't. Nothing
// here says who: no token has been trusted at this point.
function logRefusal(response: Response): void {
  if (response.status !== 401 && response.status !== 403 && response.status !== 413) return;
  const challenge = response.headers.get("www-authenticate") ?? "";
  // Our own words (insufficient_scope, invalid_token), never the caller's.
  const error = /error="([a-z_]{1,40})"/.exec(challenge)?.[1];
  const scope = error === "insufficient_scope" ? /scope="([a-z: _]{1,80})"/.exec(challenge)?.[1] : undefined;
  const reason = error ?? { 401: "not_signed_in", 403: "not_a_member", 413: "too_large" }[response.status];
  console.warn({ event: "mcp.refused", status: response.status, reason, scope });
}

// The same 401 requireMcpAuth sends for a bad token, so the client discovers
// where to sign in again.
function invalidToken(env: Env, reason: string): Response {
  const metadata = resourceMetadataUrl(env);
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: reason }, id: null },
    {
      status: 401,
      headers: { "www-authenticate": `Bearer error="invalid_token", resource_metadata="${metadata}"` },
    },
  );
}

// Step 16 (SECURITY.md R8): the largest real request is a bulk import's CSV
// (200,000 characters) wrapped in JSON, well under this. The body is read
// once, here, at most this far; the checks after it (scopes, the Events
// header, the SDK) read the copy in memory instead of the network again.
export const MAX_MCP_BODY_BYTES = 1024 * 1024;
// Step 20: Stripe's events are a few kilobytes. Anyone can call this address,
// so an oversized body is refused before its signature is worked out.
export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

type Capped = { ok: true; request: Request } | { ok: false };

async function capBody(request: Request, max: number): Promise<Capped> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > max) return { ok: false };
  if (request.body === null) return { ok: true, request };
  // No (honest) Content-Length: count as it arrives, and stop past the cap.
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return { ok: false };
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, request: new Request(request, { body }) };
}

function tooLarge(): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32600, message: `The request is larger than ${MAX_MCP_BODY_BYTES / 1024 / 1024} MiB.` }, id: null },
    { status: 413 },
  );
}

// Our discovery document (RFC 9728), named in every 401 and 403 challenge.
function resourceMetadataUrl(env: Env): string {
  return `${new URL(env.MCP_RESOURCE_URL).origin}/.well-known/oauth-protected-resource/mcp`;
}

// Step 16: the scope a non-tool method in this request needs but the token
// lacks, if any. A body that isn't JSON-RPC is left to the MCP handler, which
// answers it with a parse error; tools/call is left to the SDK's per-tool check.
async function missingScope(request: Request, granted: readonly string[]): Promise<string | undefined> {
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return undefined;
  }
  for (const message of Array.isArray(body) ? body : [body]) {
    if (!isJSONRPCRequest(message)) continue;
    const missing = await missingMethodScope(message, granted);
    if (missing) return missing;
  }
  return undefined;
}

// The same 403 the SDK sends when a tool's scope is missing (RFC 6750
// insufficient_scope), so a client handles both the same way: ask the person
// to approve the named scope, then retry.
function insufficientScope(scope: string, metadata: string): Response {
  const description = `This request needs the ${scope} scope, which the token doesn't have.`;
  return Response.json(
    { error: "insufficient_scope", error_description: description },
    {
      status: 403,
      headers: {
        "www-authenticate": `Bearer error="insufficient_scope", error_description="${description}", scope="${scope}", resource_metadata="${metadata}"`,
      },
    },
  );
}

// A JSON-RPC error inside an HTTP 403, so both the HTTP layer and the MCP
// client see why the call was refused: a valid token, but its user is no
// longer a member of its company, or has a role with no access.
function forbidden(reason: string): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32600, message: `Forbidden: ${reason}` }, id: null },
    { status: 403 },
  );
}

// Endpoints a browser-based MCP client (such as the MCP Inspector) calls from
// another origin: discovery, the signing keys, the token endpoint and client
// registration. None of them uses cookies, so allowing any origin can't let
// another site act as a signed-in user. Everything else under /api/auth (the
// sign-in and consent calls our own pages make) stays same-origin only.
function isPublicOAuthEndpoint(pathname: string): boolean {
  return (
    pathname.includes("/.well-known/") || // also /api/auth/.well-known/openid-configuration
    pathname === "/api/auth/jwks" ||
    pathname === "/api/auth/oauth2/token" ||
    pathname === "/api/auth/oauth2/register"
  );
}

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
  "access-control-max-age": "86400",
  // Lets browser clients read the 401's pointer to our discovery metadata.
  "access-control-expose-headers": "www-authenticate",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
