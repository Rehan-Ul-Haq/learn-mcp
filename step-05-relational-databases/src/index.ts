// Keep first: initialises zod before the MCP SDK and Better Auth use it.
import "./zod-first";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { getAuth } from "./auth/auth";
import { identityFrom, isAccessTokenType, resolveIdentity, toAuthInfo } from "./auth/identity";
import { consentPage, selectCompanyPage, signedInPage, signInPage } from "./auth/pages";
import { ssoSetupAction, ssoSetupPage } from "./auth/sso-setup";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler holds no request data:
// it calls createServer() for every request, so each request gets its own
// fresh McpServer, built for the one verified user making that request.
// Any path other than /mcp gets a 404.
//
// The factory reads `handler` only when a note changes, long after this line
// has run, so it can refer to the handler it is passed to.
const handler = createMcpHandler(
  (request) =>
    createServer({
      // Who is calling: checked by mcpWithAuth() below before this runs, and
      // passed in by the MCP SDK as authInfo.
      identity: identityFrom(request.authInfo),
      // Publishes notifications/resources/list_changed to every client that
      // has an open subscriptions/listen stream on THIS handler, in THIS
      // isolate (one running copy of the Worker), and asked for resource list
      // changes. Clients connected to other copies don't hear it; they see the
      // change on their next resources/list. That's fine: the notification is
      // only a hint to re-list early, and KV (not memory) holds the notes.
      //
      // It also reaches other users' clients: the SDK's event bus has no
      // per-user filter. It names no note and no user, and a re-list shows
      // each client only its own user's notes, so nothing leaks; another
      // user's client just re-lists for nothing.
      onNotesChanged: () => handler.notify.resourcesChanged(),
    }),
  { route: "/mcp" },
);

// The sign-in pages Better Auth's authorize step sends people to, plus the
// page where a company admin sets up single sign-on.
const PAGES: Record<string, (request: Request) => Promise<Response>> = {
  "/sign-in": signInPage,
  "/select-company": selectCompanyPage,
  "/consent": consentPage,
  "/signed-in": signedInPage,
  "/sso-setup": ssoSetupPage,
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

// Wrap the handler in an object: Wrangler would treat a bare function as the
// default export differently (as a WorkerEntrypoint class).
export default {
  async fetch(request, env, ctx) {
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

    // The MCP endpoint needs a valid token. A browser's CORS preflight
    // (OPTIONS) never carries one, so it goes straight to the handler, which
    // answers it without running any tool.
    if (pathname === "/mcp" && request.method !== "OPTIONS") return mcpWithAuth(request, env);

    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;

// Checks the bearer token, works out who is calling, then hands the request to
// the MCP handler with that identity attached.
//
// requireMcpAuth (from Better Auth) checks the token's signature against our
// own signing keys (read in-process, no HTTP call), its issuer, its expiry,
// and that its audience is exactly our MCP endpoint, so a token issued for
// another server is refused. With no token, or a bad one, it answers 401 with
//   WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp"
// which is how Claude and ChatGPT discover where to sign the user in.
async function mcpWithAuth(request: Request, env: Env): Promise<Response> {
  const protectedHandler = requireMcpAuth(
    getAuth(),
    async (verifiedRequest, claims) => {
      // "Bearer <token>" (or "DPoP <token>"): the part after the scheme.
      const token = verifiedRequest.headers.get("authorization")?.split(" ")[1] ?? "";
      // Signed by us, but not an access token (RFC 9068): 401.
      if (!isAccessTokenType(token)) return invalidToken(env, "The token is not an access token.");
      const result = await resolveIdentity(env.AUTH_DB, claims);
      // Valid token, but no right to act in that company (any more): 403.
      if (!result.ok) return forbidden(result.reason);
      return handler.fetch(verifiedRequest, { authInfo: toAuthInfo(result.identity, token, claims) });
    },
    { resource: env.MCP_RESOURCE_URL },
  );

  const response = await protectedHandler(request);
  // The MCP handler adds its own CORS headers; add ours to the 401 and 403
  // answers too, so a browser-based client can read the WWW-Authenticate header.
  return response.status === 401 || response.status === 403 ? withCors(response) : response;
}

// The same 401 requireMcpAuth sends for a bad token, so the client discovers
// where to sign in again.
function invalidToken(env: Env, reason: string): Response {
  const metadata = `${new URL(env.MCP_RESOURCE_URL).origin}/.well-known/oauth-protected-resource/mcp`;
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: reason }, id: null },
    {
      status: 401,
      headers: { "www-authenticate": `Bearer error="invalid_token", resource_metadata="${metadata}"` },
    },
  );
}

// A JSON-RPC error inside an HTTP 403, so both the HTTP layer and the MCP
// client see why the call was refused.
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
