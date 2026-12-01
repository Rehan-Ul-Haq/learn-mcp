// Keep first: initialises zod before the MCP SDK and Better Auth use it.
import "./zod-first";
import { createMcpHandler } from "agents/mcp/server";
import { getAuth } from "./auth/auth";
import { consentPage, selectCompanyPage, signInPage } from "./auth/pages";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler holds no request data:
// it calls createServer() for every request, so each request gets its own
// fresh McpServer. Any path other than /mcp gets a 404.
//
// The factory reads `handler` only when a note changes, long after this line
// has run, so it can refer to the handler it is passed to.
const handler = createMcpHandler(
  () =>
    createServer({
      // Publishes notifications/resources/list_changed to every client that
      // has an open subscriptions/listen stream on THIS handler, in THIS
      // isolate (one running copy of the Worker), and asked for resource list
      // changes. Clients connected to other copies don't hear it; they see the
      // change on their next resources/list. That's fine: the notification is
      // only a hint to re-list early, and KV (not memory) holds the notes.
      onNotesChanged: () => handler.notify.resourcesChanged(),
    }),
  { route: "/mcp" },
);

// The sign-in pages Better Auth's authorize step sends people to.
const PAGES: Record<string, (request: Request) => Promise<Response>> = {
  "/sign-in": signInPage,
  "/select-company": selectCompanyPage,
  "/consent": consentPage,
};

// Wrap the handler in an object: Wrangler would treat a bare function as the
// default export differently (as a WorkerEntrypoint class).
export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // Better Auth answers its own API (/api/auth/...) and the discovery
    // documents MCP clients fetch after a 401 (/.well-known/...).
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      if (isPublicOAuthEndpoint(pathname)) {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
        return withCors(await getAuth().handler(request));
      }
      return getAuth().handler(request);
    }

    const page = PAGES[pathname];
    if (page && request.method === "GET") return page(request);

    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;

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
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
