// The whole connect flow an AI app runs against our server, step by step:
// discovery, registration, sign-in, (company choice), consent, token.
// Each test is one person connecting a client, with the same requests Claude
// or ChatGPT would send.

import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { isPublicHostname } from "../src/auth/cimd-fetch";

const BASE = "http://localhost:8787";
const RESOURCE = `${BASE}/mcp`;
const REDIRECT_URI = "https://client.example/callback";

function call(path: string, init: RequestInit = {}): Promise<Response> {
  return exports.default.fetch(new Request(`${BASE}${path}`, { redirect: "manual", ...init }));
}

// A browser session: keeps the session cookie between requests and sends the
// Origin header Better Auth expects on POSTs from our own pages.
class Browser {
  cookies = new Map<string, string>();

  async send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("origin", BASE);
    // Like our pages' fetch calls; a page navigation passes text/html instead.
    if (!headers.has("accept")) headers.set("accept", "application/json");
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await call(path, { ...init, headers });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const eq = pair.indexOf("=");
      this.cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    return response;
  }

  async postJson<T>(path: string, body: unknown): Promise<T> {
    const response = await this.send(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await response.json()) as T;
    if (!response.ok) throw new Error(`${path} -> ${response.status} ${JSON.stringify(data)}`);
    return data;
  }
}

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function pkce() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

function jwtPayload(token: string): Record<string, unknown> {
  const part = token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/");
  return JSON.parse(atob(part));
}

// Registers a client the DCR way (the fallback). CIMD clients skip this.
async function registerClient(): Promise<string> {
  const response = await call("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test AI app",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(response.status).toBe(201); // RFC 7591: 201 Created
  return ((await response.json()) as { client_id: string }).client_id;
}

async function signUp(browser: Browser, email: string): Promise<string> {
  const { user } = await browser.postJson<{ user: { id: string } }>("/api/auth/sign-up/email", {
    name: "Test User",
    email,
    password: "correct-horse-battery",
  });
  return user.id;
}

// Starts an authorization as the AI app would, then follows our pages.
async function authorize(browser: Browser, clientId: string, challenge: string): Promise<URL> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid offline_access",
    state: "state-123",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  const response = await browser.send(`/api/auth/oauth2/authorize?${query}`, { headers: { accept: "text/html" } });
  expect(response.status).toBe(302);
  return new URL(response.headers.get("location")!, BASE);
}

// What our pages send back: only the signed part of the query.
function signedQuery(pageUrl: URL): string {
  const signed = new Set(pageUrl.searchParams.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [k, v] of pageUrl.searchParams) if (k === "sig" || k === "ba_param" || signed.has(k)) out.append(k, v);
  return out.toString();
}

async function exchangeCode(clientId: string, redirect: URL, verifier: string) {
  expect(redirect.origin + redirect.pathname).toBe(REDIRECT_URI);
  const response = await call("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: redirect.searchParams.get("code")!,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      resource: RESOURCE,
    }),
  });
  const body = (await response.json()) as { access_token: string; refresh_token?: string };
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body;
}

async function companiesOf(userId: string) {
  const { results } = await env.AUTH_DB.prepare(
    "SELECT organizationId AS id, role FROM member WHERE userId = ? ORDER BY createdAt",
  )
    .bind(userId)
    .all<{ id: string; role: string }>();
  return results;
}

describe("discovery", () => {
  it("points from the MCP resource to our authorization server", async () => {
    const resource = (await (await call("/.well-known/oauth-protected-resource/mcp")).json()) as Record<string, unknown>;
    expect(resource.resource).toBe(RESOURCE);
    expect(resource.authorization_servers).toEqual([`${BASE}/api/auth`]);
  });

  it("advertises CIMD first, with DCR as the fallback", async () => {
    const response = await call("/.well-known/oauth-authorization-server/api/auth");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const metadata = (await response.json()) as Record<string, unknown>;
    // Claude uses CIMD only when it sees both of these.
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
    expect(metadata.registration_endpoint).toBe(`${BASE}/api/auth/oauth2/register`);
    expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
    expect(metadata.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
  });
});

describe("connecting a client", () => {
  it("creates a personal company on first sign-in and puts it in the token", async () => {
    const browser = new Browser();
    const clientId = await registerClient();
    const userId = await signUp(browser, "first@example.com");

    // First sign-in made a personal company, with the user as admin.
    const companies = await companiesOf(userId);
    expect(companies).toHaveLength(1);
    expect(companies[0].role).toBe("admin");

    // One company: no picker, straight to consent.
    const { verifier, challenge } = await pkce();
    const consentUrl = await authorize(browser, clientId, challenge);
    expect(consentUrl.pathname).toBe("/consent");

    const { url } = await browser.postJson<{ url: string }>("/api/auth/oauth2/consent", {
      accept: true,
      oauth_query: signedQuery(consentUrl),
    });
    const tokens = await exchangeCode(clientId, new URL(url), verifier);

    const claims = jwtPayload(tokens.access_token);
    expect(claims.sub).toBe(userId);
    expect(claims.org_id).toBe(companies[0].id);
    expect(claims.iss).toBe(`${BASE}/api/auth`);
    // Audience-bound to our MCP endpoint (RFC 8707).
    expect([claims.aud].flat()).toContain(RESOURCE);
    expect(tokens.refresh_token).toBeTruthy();
  });

  it("asks a member of two companies to choose, and seals that choice in the token", async () => {
    const browser = new Browser();
    const clientId = await registerClient();
    const userId = await signUp(browser, "two@example.com");
    const { id: secondCompany } = await browser.postJson<{ id: string }>("/api/auth/organization/create", {
      name: "Second Co",
      slug: `second-${userId.toLowerCase()}`,
    });

    const { verifier, challenge } = await pkce();
    const pickerUrl = await authorize(browser, clientId, challenge);
    expect(pickerUrl.pathname).toBe("/select-company");

    await browser.postJson("/api/auth/organization/set-active", { organizationId: secondCompany });
    const next = await browser.postJson<{ url: string }>("/api/auth/oauth2/continue", {
      postLogin: true,
      oauth_query: signedQuery(pickerUrl),
    });
    const consentUrl = new URL(next.url, BASE);
    expect(consentUrl.pathname).toBe("/consent");

    const { url } = await browser.postJson<{ url: string }>("/api/auth/oauth2/consent", {
      accept: true,
      oauth_query: signedQuery(consentUrl),
    });
    const tokens = await exchangeCode(clientId, new URL(url), verifier);
    expect(jwtPayload(tokens.access_token).org_id).toBe(secondCompany);
  });

  it("refuses a tampered query from the sign-in pages", async () => {
    const browser = new Browser();
    const clientId = await registerClient();
    await signUp(browser, "tamper@example.com");
    const { challenge } = await pkce();
    const consentUrl = await authorize(browser, clientId, challenge);
    consentUrl.searchParams.set("redirect_uri", "https://attacker.example/steal");

    const response = await browser.send("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accept: true, oauth_query: signedQuery(consentUrl) }),
    });
    expect(response.status).toBe(400);
  });
});

describe("sign-in pages", () => {
  it("serves the sign-in page with a strict content security policy", async () => {
    const response = await call("/sign-in");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await response.text()).toContain("Sign in to Stockroom");
  });

  it("tells someone without a session to reconnect, instead of showing consent", async () => {
    const response = await call("/consent?client_id=x");
    expect(response.status).toBe(401);
  });
});

describe("CIMD fetcher host check", () => {
  it.each(["claude.ai", "chatgpt.com", "client.example.org"])("allows %s", (host) => {
    expect(isPublicHostname(host)).toBe(true);
  });
  it.each(["localhost", "127.0.0.1", "[::1]", "10.0.0.5", "printer.local", "db.internal", "intranet"])(
    "refuses %s",
    (host) => {
      expect(isPublicHostname(host)).toBe(false);
    },
  );
});
