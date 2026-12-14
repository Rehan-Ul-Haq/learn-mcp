// Single sign-on, end to end, against a fake company identity provider.
//
// The fake provider (fakeIdp below) answers the three requests our Worker
// makes to a real one: the discovery document (when an admin links it), the
// token endpoint and the signing keys (when someone signs in). Its ID tokens
// are signed with a key made in the test, exactly as Okta or Entra would sign
// theirs. Everything else (our pages, Better Auth, the OAuth flow, /mcp) is
// the real code.

import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { providerIdFor } from "../src/auth/sso-setup";
import {
  authorize,
  BASE,
  Browser,
  call,
  connectMemberOf,
  connectNewUser,
  exchangeCode,
  mcpClient,
  pkce,
  registerClient,
  signedQuery,
  signUp,
} from "./helpers/oauth";

const ISSUER = "https://login.acme-staff.com";
const CLIENT_ID = "stockroom-at-acme";
// Every test's company gets its own email domain: they share one database.
let DOMAIN = "acme-staff.com";

// ---------------------------------------------------------------------------
// The fake identity provider

function b64url(data: ArrayBuffer | Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

const keyPair = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const publicJwk = { ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)), kid: "acme-key-1", alg: "RS256", use: "sig" };

async function signIdToken(claims: Record<string, unknown>): Promise<string> {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "acme-key-1" }));
  const body = b64url(JSON.stringify(claims));
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(signature)}`;
}

// Who the fake provider says signs in next, and what it was asked for.
let nextPerson = { sub: "acme-sam", email: `sam@${DOMAIN}`, name: "Sam Staff" };
let lastNonce: string | undefined;
let discoveryIssuer = ISSUER;

async function fakeIdp(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== ISSUER) throw new Error(`Unexpected outbound request in test: ${url.href}`);
  switch (url.pathname) {
    case "/.well-known/openid-configuration":
      return Response.json({
        issuer: discoveryIssuer,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/keys`,
      });
    case "/keys":
      return Response.json({ keys: [publicJwk] });
    case "/token": {
      const form = new URLSearchParams(String(init?.body ?? (input instanceof Request ? await input.text() : "")));
      if (form.get("code") !== "good-code") return Response.json({ error: "invalid_grant" }, { status: 400 });
      const now = Math.floor(Date.now() / 1000);
      const idToken = await signIdToken({
        iss: ISSUER,
        aud: CLIENT_ID,
        sub: nextPerson.sub,
        email: nextPerson.email,
        name: nextPerson.name,
        iat: now,
        exp: now + 300,
        ...(lastNonce ? { nonce: lastNonce } : {}),
      });
      return Response.json({ access_token: "idp-access-token", token_type: "Bearer", expires_in: 300, id_token: idToken });
    }
    default:
      return new Response("not found", { status: 404 });
  }
}

beforeEach(() => {
  DOMAIN = `acme-${crypto.randomUUID().slice(0, 8)}.com`;
  nextPerson = { sub: `acme-sam-${DOMAIN}`, email: `sam@${DOMAIN}`, name: "Sam Staff" };
  lastNonce = undefined;
  discoveryIssuer = ISSUER;
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeIdp);
});
afterEach(() => vi.restoreAllMocks());

// ---------------------------------------------------------------------------
// Helpers

function setup(browser: Browser, action: string, body: Record<string, unknown>): Promise<Response> {
  return browser.send(`/sso-setup/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

// A company whose admin has linked the fake provider, with the domain verified.
async function companyWithSso() {
  const admin = await connectNewUser();
  const response = await setup(admin.browser, "register", {
    companyId: admin.orgId,
    issuer: ISSUER,
    domain: DOMAIN,
    clientId: CLIENT_ID,
    clientSecret: "acme-client-secret",
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const providerId = providerIdFor(admin.orgId);
  // In real life: the admin adds the DNS TXT record and presses "check DNS".
  await env.AUTH_DB.prepare("UPDATE ssoProvider SET domainVerified = 1 WHERE providerId = ?").bind(providerId).run();
  return { admin, providerId, setupResponse: (await response.json()) as { dnsRecord: { name: string; value: string } } };
}

// "Sign in with your company": our page posts the work email, the browser
// goes to the identity provider, the person signs in there, and the provider
// sends them back to our callback with a code.
async function signInWithSso(browser: Browser, providerId: string, oauthQuery?: string): Promise<Response> {
  const start = await browser.postJson<{ url: string }>("/api/auth/sign-in/sso", {
    email: nextPerson.email,
    callbackURL: "/signed-in",
    errorCallbackURL: "/sign-in",
    ...(oauthQuery ? { oauth_query: oauthQuery } : {}),
  });
  const atIdp = new URL(start.url);
  expect(atIdp.origin + atIdp.pathname).toBe(`${ISSUER}/authorize`);
  expect(atIdp.searchParams.get("redirect_uri")).toBe(`${BASE}/api/auth/sso/callback/${providerId}`);
  lastNonce = atIdp.searchParams.get("nonce") ?? undefined;
  const back = new URLSearchParams({ code: "good-code", state: atIdp.searchParams.get("state") ?? "" });
  return browser.send(`/api/auth/sso/callback/${providerId}?${back}`, { headers: { accept: "text/html" } });
}

async function membershipsOf(email: string) {
  const { results } = await env.AUTH_DB.prepare(
    "SELECT m.organizationId, m.role FROM member m JOIN user u ON u.id = m.userId WHERE u.email = ?",
  )
    .bind(email)
    .all<{ organizationId: string; role: string }>();
  return results;
}

// ---------------------------------------------------------------------------

describe("linking a company's identity provider (/sso-setup)", () => {
  it("lets an admin link it, and tells them the DNS record to add", async () => {
    const { providerId, setupResponse } = await companyWithSso();
    expect(setupResponse.dnsRecord.name).toBe(`_better-auth-token-${providerId}.${DOMAIN}`);
    expect(setupResponse.dnsRecord.value.length).toBeGreaterThan(10);
  });

  it("refuses a plain member of the company", async () => {
    const admin = await connectNewUser();
    const member = await connectMemberOf(admin.orgId);
    const response = await setup(member.browser, "register", {
      companyId: admin.orgId,
      issuer: ISSUER,
      domain: DOMAIN,
      clientId: CLIENT_ID,
      clientSecret: "x",
    });
    expect(response.status).toBe(403);
  });

  it("refuses a request from another site", async () => {
    const admin = await connectNewUser();
    const response = await admin.browser.send("/sso-setup/register", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ companyId: admin.orgId, issuer: ISSUER, domain: DOMAIN, clientId: CLIENT_ID, clientSecret: "x" }),
    });
    // The Browser helper always sets our own origin, so check the raw rule too.
    const raw = await call("/sso-setup/register", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: "{}",
    });
    expect([response.status, raw.status]).toContain(403);
    expect(raw.status).toBe(403);
  });

  it("refuses a discovery document that names a different issuer", async () => {
    discoveryIssuer = "https://someone-else.example.com";
    const admin = await connectNewUser();
    const response = await setup(admin.browser, "register", {
      companyId: admin.orgId,
      issuer: ISSUER,
      domain: DOMAIN,
      clientId: CLIENT_ID,
      clientSecret: "x",
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("different issuer");
  });

  it("closes Better Auth's own SSO management endpoints over HTTP", async () => {
    const { admin } = await companyWithSso();
    for (const path of ["/api/auth/sso/register", "/api/auth/sso/providers", "/api/auth/sso/verify-domain", "/api/auth/sso/saml2/sp/metadata"]) {
      const response = await admin.browser.send(path, { method: path.endsWith("register") || path.endsWith("domain") ? "POST" : "GET" });
      expect(response.status, path).toBe(404);
    }
  });
});

describe("one company per domain", () => {
  it("refuses a domain another company has already verified", async () => {
    await companyWithSso();
    const other = await connectNewUser();
    const response = await setup(other.browser, "register", {
      companyId: other.orgId,
      issuer: ISSUER,
      domain: DOMAIN,
      clientId: CLIENT_ID,
      clientSecret: "x",
    });
    expect(response.status).toBe(409);
  });
});

describe("signing in with your company while connecting an AI app", () => {
  it("signs staff in through their identity provider, then carries on to consent and a normal token", async () => {
    const { admin, providerId } = await companyWithSso();

    // The AI app starts connecting; the person isn't signed in, so they land
    // on our sign-in page and choose "Sign in with your company".
    const browser = new Browser();
    const clientId = await registerClient();
    const { verifier, challenge } = await pkce();
    const signInUrl = await authorize(browser, clientId, challenge);
    expect(signInUrl.pathname).toBe("/sign-in");

    const back = await signInWithSso(browser, providerId, signedQuery(signInUrl));
    // The same authorization carries on: straight to consent (one company).
    expect(back.status).toBe(302);
    const consentUrl = new URL(back.headers.get("location")!, BASE);
    expect(consentUrl.pathname).toBe("/consent");

    const { url } = await browser.postJson<{ url: string }>("/api/auth/oauth2/consent", {
      accept: true,
      oauth_query: signedQuery(consentUrl),
    });
    const { access_token } = await exchangeCode(clientId, new URL(url), verifier);

    // Our token, our company, our role: a plain member of the admin's company.
    const client = await mcpClient(access_token);
    try {
      const me = (await client.callTool({ name: "whoami", arguments: {} })).structuredContent as Record<string, string>;
      expect(me).toMatchObject({ email: `sam@${DOMAIN}`, companyId: admin.orgId, role: "member" });
    } finally {
      await client.close();
    }
    // Company staff get no personal company of their own.
    expect(await membershipsOf(`sam@${DOMAIN}`)).toEqual([{ organizationId: admin.orgId, role: "member" }]);
  });

  it("lands someone in two companies on the SSO company, and gives each connection one company only", async () => {
    const { admin, providerId } = await companyWithSso();
    await signInWithSso(new Browser(), providerId); // first sign-in: joins the admin's company

    // Another company adds them too. Dated first, so it is their "oldest" one.
    const other = await connectNewUser();
    await env.AUTH_DB.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) SELECT ?, ?, id, 'admin', '2020-01-01T00:00:00.000Z' FROM user WHERE email = ?",
    )
      .bind(crypto.randomUUID(), other.orgId, `sam@${DOMAIN}`)
      .run();

    const connectTo = async (companyId: string) => {
      const browser = new Browser();
      const clientId = await registerClient();
      const { verifier, challenge } = await pkce();
      const signInUrl = await authorize(browser, clientId, challenge);
      const back = await signInWithSso(browser, providerId, signedQuery(signInUrl));
      const picker = new URL(back.headers.get("location")!, BASE);
      expect(picker.pathname).toBe("/select-company"); // in two companies, so they choose
      const html = await (await browser.send(picker.pathname + picker.search, { headers: { accept: "text/html" } })).text();
      expect(/value="([^"]+)" checked/.exec(html)?.[1]).toBe(admin.orgId); // the SSO company is preselected

      await browser.postJson("/api/auth/organization/set-active", { organizationId: companyId });
      const next = await browser.postJson<{ url: string }>("/api/auth/oauth2/continue", { postLogin: true, oauth_query: signedQuery(picker) });
      const { url } = await browser.postJson<{ url: string }>("/api/auth/oauth2/consent", {
        accept: true,
        oauth_query: signedQuery(new URL(next.url, BASE)),
      });
      const client = await mcpClient((await exchangeCode(clientId, new URL(url), verifier)).access_token);
      try {
        return (await client.callTool({ name: "whoami", arguments: {} })).structuredContent;
      } finally {
        await client.close();
      }
    };
    // The role belongs to the membership, so it differs by company.
    expect(await connectTo(admin.orgId)).toMatchObject({ companyId: admin.orgId, role: "member" });
    expect(await connectTo(other.orgId)).toMatchObject({ companyId: other.orgId, role: "admin" });
  });

  it("refuses until the company has proved it owns the domain", async () => {
    const { providerId } = await companyWithSso();
    await env.AUTH_DB.prepare("UPDATE ssoProvider SET domainVerified = 0 WHERE providerId = ?").bind(providerId).run();
    const response = await new Browser().send("/api/auth/sign-in/sso", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `sam@${DOMAIN}`, callbackURL: "/signed-in" }),
    });
    expect(response.status).toBe(401);
  });

  it("doesn't bring back someone an admin removed, when they sign in again", async () => {
    const { admin, providerId } = await companyWithSso();
    await signInWithSso(new Browser(), providerId);
    expect(await membershipsOf(`sam@${DOMAIN}`)).toHaveLength(1);

    await env.AUTH_DB.prepare(
      "DELETE FROM member WHERE organizationId = ? AND userId = (SELECT id FROM user WHERE email = ?)",
    )
      .bind(admin.orgId, `sam@${DOMAIN}`)
      .run();
    await signInWithSso(new Browser(), providerId);
    // Still removed, and no personal company appeared either.
    expect(await membershipsOf(`sam@${DOMAIN}`)).toEqual([]);
  });

  it("won't take over an existing password account with the same email", async () => {
    const { providerId } = await companyWithSso();
    nextPerson = { sub: `acme-pat-${DOMAIN}`, email: `pat@${DOMAIN}`, name: "Pat" };
    await signUp(new Browser(), `pat@${DOMAIN}`);

    const back = await signInWithSso(new Browser(), providerId);
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toContain("error=account");
    // No session was handed out for Pat's account.
    expect(back.headers.getSetCookie().some((c) => c.includes("session_token=") && !c.includes("Max-Age=0"))).toBe(false);
  });
});
