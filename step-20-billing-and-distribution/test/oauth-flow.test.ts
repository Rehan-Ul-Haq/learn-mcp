// The whole connect flow an AI app runs against our server, step by step:
// discovery, registration, sign-in, (company choice), consent, token.
// Each test is one person connecting a client, with the same requests Claude
// or ChatGPT would send.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { isPublicHostname } from "../src/auth/cimd-fetch";
import {
  authorize,
  BASE,
  Browser,
  call,
  createCompany,
  exchangeCode,
  jwtPayload,
  pkce,
  registerClient,
  RESOURCE,
  signedQuery,
  signUp,
  startAuthorize,
} from "./helpers/oauth";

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
    const secondCompany = await createCompany(userId, "Second Co");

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

  it("asks a browser that is already signed in which account to use, and lets a new person connect", async () => {
    const browser = new Browser();
    const clientId = await registerClient();
    const first = await signUp(browser, "already-here@example.com");
    const { verifier, challenge } = await pkce();

    const choice = await startAuthorize(browser, clientId, challenge);
    expect(choice.pathname).toBe("/select-account");
    const html = await (await browser.send(choice.pathname + choice.search, { headers: { accept: "text/html" } })).text();
    expect(html).toContain("already-here@example.com");
    expect(html).toContain("Use a different account");

    // "Use a different account" opens /sign-in with the same signed request.
    const { url: next } = await browser.postJson<{ url: string }>("/api/auth/sign-up/email", {
      name: "Second Person",
      email: "second-person@example.com",
      password: "correct-horse-battery",
      oauth_query: signedQuery(choice),
    });
    const consentUrl = new URL(next, BASE);
    expect(consentUrl.pathname).toBe("/consent"); // not asked again: they just signed in
    const { url } = await browser.postJson<{ url: string }>("/api/auth/oauth2/consent", { accept: true, oauth_query: signedQuery(consentUrl) });
    const claims = jwtPayload((await exchangeCode(clientId, new URL(url), verifier)).access_token);
    expect(claims.sub).not.toBe(first);
    expect(claims.org_id).not.toBe((await companiesOf(first))[0].id);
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
