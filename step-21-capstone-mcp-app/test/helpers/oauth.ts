// Test helpers that connect the way Claude or ChatGPT does: register a
// client, sign a user in, consent, swap the code for a token, then call /mcp
// with it. Every token in the tests comes from this real flow, never from a
// shortcut, so the tests prove the same path production uses.

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";

export const BASE = "http://localhost:8787";
export const RESOURCE = `${BASE}/mcp`;
export const REDIRECT_URI = "https://client.example/callback";

// A random public-looking IP address. In production Cloudflare puts the
// visitor's IP in cf-connecting-ip, and Better Auth rate-limits per IP. Each
// test visitor gets their own, so tests don't share one rate-limit bucket.
export function randomIp(): string {
  const byte = () => 1 + Math.floor(Math.random() * 254);
  return `203.${byte()}.${byte()}.${byte()}`;
}

export function call(path: string, init: RequestInit = {}): Promise<Response> {
  const request = new Request(`${BASE}${path}`, { redirect: "manual", ...init });
  if (!request.headers.has("cf-connecting-ip")) request.headers.set("cf-connecting-ip", randomIp());
  return exports.default.fetch(request);
}

// A browser session: keeps the session cookie between requests and sends the
// Origin header Better Auth expects on POSTs from our own pages.
export class Browser {
  cookies = new Map<string, string>();
  // One person, one IP address, for every request this browser makes.
  ip = randomIp();

  async send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("origin", BASE);
    headers.set("cf-connecting-ip", this.ip);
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

export async function pkce() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

export function jwtPayload(token: string): Record<string, unknown> {
  const part = token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/");
  return JSON.parse(atob(part));
}

// Registers a client the DCR way (the fallback). CIMD clients skip this.
export async function registerClient(): Promise<string> {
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

// `company` is what they name on the form; null for somebody who was invited.
export async function signUp(browser: Browser, email: string, company: string | null = "Test Company"): Promise<string> {
  const { user } = await browser.postJson<{ user: { id: string } }>("/api/auth/sign-up/email", {
    name: "Test User",
    email,
    password: "correct-horse-battery",
    ...(company === null ? {} : { companyName: company }),
  });
  return user.id;
}

// What Claude and ChatGPT ask for: a refresh token plus all
// three Stockroom scopes (src/auth/scopes.ts). Scope tests pass fewer.
export const DEFAULT_SCOPE = "openid offline_access inventory:read inventory:write company:admin";

// Starts an authorization as the AI app would, and returns the next page the
// person has to act on. Already signed in, they press Continue first.
export async function authorize(browser: Browser, clientId: string, challenge: string, scope = DEFAULT_SCOPE): Promise<URL> {
  const page = await startAuthorize(browser, clientId, challenge, scope);
  if (page.pathname !== "/select-account") return page;
  const { url } = await browser.postJson<{ url: string }>("/api/auth/oauth2/continue", { selected: true, oauth_query: signedQuery(page) });
  return new URL(url, BASE);
}

// The first page only.
export async function startAuthorize(browser: Browser, clientId: string, challenge: string, scope = DEFAULT_SCOPE): Promise<URL> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope,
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
export function signedQuery(pageUrl: URL): string {
  const signed = new Set(pageUrl.searchParams.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [k, v] of pageUrl.searchParams) if (k === "sig" || k === "ba_param" || signed.has(k)) out.append(k, v);
  return out.toString();
}

export async function exchangeCode(clientId: string, redirect: URL, verifier: string) {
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

export interface Connection {
  accessToken: string;
  userId: string;
  orgId: string;
  browser: Browser;
}

// A signed-in browser connects a new client. If the user belongs to more than
// one company they get the picker, and choose `company` there, as a person
// would on /select-company.
export async function connectBrowser(browser: Browser, userId: string, company?: string, scope = DEFAULT_SCOPE): Promise<Connection> {
  const clientId = await registerClient();
  const { verifier, challenge } = await pkce();
  let consentUrl = await authorize(browser, clientId, challenge, scope);
  if (consentUrl.pathname === "/select-company") {
    if (!company) throw new Error("This user belongs to several companies: say which one to choose");
    await browser.postJson("/api/auth/organization/set-active", { organizationId: company });
    const next = await browser.postJson<{ url: string }>("/api/auth/oauth2/continue", {
      postLogin: true,
      oauth_query: signedQuery(consentUrl),
    });
    consentUrl = new URL(next.url, BASE);
  }
  const { url } = await browser.postJson<{ url: string }>("/api/auth/oauth2/consent", {
    accept: true,
    oauth_query: signedQuery(consentUrl),
  });
  const { access_token } = await exchangeCode(clientId, new URL(url), verifier);
  return { accessToken: access_token, userId, orgId: String(jwtPayload(access_token).org_id), browser };
}

// A brand-new user (with a company of their own) connects a client.
export async function connectNewUser(email = `user-${crypto.randomUUID()}@example.com`, scope = DEFAULT_SCOPE): Promise<Connection> {
  const browser = new Browser();
  const userId = await signUp(browser, email);
  return connectBrowser(browser, userId, undefined, scope);
}

// Adds an existing user to a company with a role, the way a manager's invite
// would end up (written straight to the member table, to keep tests short).
export async function addMember(orgId: string, userId: string, role: "manager" | "staff"): Promise<void> {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString()) // ISO text, as Better Auth writes it
    .run();
}

// Creates another company with `userId` as its manager. Written straight to D1,
// because the HTTP endpoint for creating companies is turned off (options.ts).
export async function createCompany(userId: string, name: string): Promise<string> {
  const id = crypto.randomUUID();
  await env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
    .bind(id, name, `company-${id}`, new Date().toISOString())
    .run();
  await addMember(id, userId, "manager");
  return id;
}

// A brand-new user who also works at `orgId`, as staff (or as a manager, when
// `role` says so), connected to it.
export async function connectMemberOf(orgId: string, scope = DEFAULT_SCOPE, role: "manager" | "staff" = "staff"): Promise<Connection> {
  const browser = new Browser();
  const userId = await signUp(browser, `${role}-${crypto.randomUUID()}@example.com`);
  await addMember(orgId, userId, role);
  return connectBrowser(browser, userId, orgId, scope);
}

// A real MCP client that sends the token on every request, the way Claude
// and ChatGPT do after signing in. Requests go straight to our Worker's fetch.
export async function mcpClient(
  accessToken: string,
  clientOptions?: ConstructorParameters<typeof Client>[1],
): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    fetch: (input, init) => {
      const request = new Request(input, init);
      request.headers.set("authorization", `Bearer ${accessToken}`);
      // Real HTTP requests always carry Host, and the MCP handler checks it
      // (DNS-rebinding protection); a Request built in a test has none.
      request.headers.set("host", new URL(BASE).host);
      return exports.default.fetch(request);
    },
  });
  const client = new Client({ name: "test-client", version: "1.0.0" }, clientOptions);
  await client.connect(transport);
  return client;
}

// The usual case in tests: a fresh user, connected.
export async function connectClient(clientOptions?: ConstructorParameters<typeof Client>[1]): Promise<Client> {
  const { accessToken } = await connectNewUser();
  return mcpClient(accessToken, clientOptions);
}
