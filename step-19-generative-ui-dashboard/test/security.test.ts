// The fixes from the step 4 security review, each pinned by a test:
// token checks, rate limiting, the secret check, the consent page, the CIMD
// fetcher's limits and the OAuth endpoints that are turned off.

import { afterEach, describe, expect, it, vi } from "vitest";
import { getAuth, requireStrongSecret } from "../src/auth/auth";
import { fetchClientMetadataResource } from "../src/auth/cimd-fetch";
import {
  authorize,
  BASE,
  Browser,
  call,
  connectNewUser,
  jwtPayload,
  pkce,
  randomIp,
  registerClient,
  RESOURCE,
  signUp,
} from "./helpers/oauth";

function mcpWithToken(token: string): Promise<Response> {
  return call("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      host: new URL(BASE).host,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
}

// A JWT signed with OUR keys, but not issued by the OAuth flow: what an
// attacker would need some other signing path for.
async function signWithOurKeys(claims: Record<string, unknown>): Promise<string> {
  const { token } = await getAuth().api.signJWT({ body: { payload: claims } });
  return token;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("token validation", () => {
  it("accepts the real access token (the control for the tests below)", async () => {
    const { accessToken } = await connectNewUser();
    expect([jwtPayload(accessToken).aud].flat()).toContain(RESOURCE);
    expect((await mcpWithToken(accessToken)).status).toBe(200);
  });

  it("refuses a token signed with our keys that isn't an access token (typ at+jwt)", async () => {
    const { accessToken } = await connectNewUser();
    const real = jwtPayload(accessToken);
    // Every claim copied from a real token; only the header's typ is missing.
    const token = await signWithOurKeys({ ...real, iat: undefined, exp: undefined });
    const response = await mcpWithToken(token);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect(await response.text()).toContain("not an access token");
  });

  it("refuses a token issued for another server (wrong audience)", async () => {
    const { accessToken } = await connectNewUser();
    const real = jwtPayload(accessToken);
    const token = await signWithOurKeys({ ...real, aud: "https://other-server.example/mcp", iat: undefined, exp: undefined });
    const response = await mcpWithToken(token);
    expect(response.status).toBe(401);
    // Refused by requireMcpAuth's audience check, before our typ check runs.
    expect(await response.text()).not.toContain("not an access token");
  });

  // Step 16 (SECURITY.md R10): access tokens last 15 minutes, not an hour.
  it("still accepts an access token after 14 minutes", async () => {
    const { accessToken } = await connectNewUser();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 14 * 60 * 1000);
    expect((await mcpWithToken(accessToken)).status).toBe(200);
  });

  it("refuses an access token once it has expired (after 15 minutes)", async () => {
    const { accessToken } = await connectNewUser();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 16 * 60 * 1000);
    const response = await mcpWithToken(accessToken);
    expect(response.status).toBe(401);
    expect(await response.text()).toContain("expired");
  });
});

// Step 16 (SECURITY.md R8): a size cap before anything reads the body.
describe("request size", () => {
  const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { padding: "x".repeat(1_100_000) } });

  it("refuses a body over 1 MiB with 413, before the token is even checked", async () => {
    const response = await call("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: big });
    expect(response.status).toBe(413);
  });

  it("refuses it with a valid token too, and still answers a normal request", async () => {
    const { accessToken } = await connectNewUser();
    const response = await call("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        host: new URL(BASE).host,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: big,
    });
    expect(response.status).toBe(413);
    expect((await mcpWithToken(accessToken)).status).toBe(200); // the body is read once and passed on
  });
});

describe("rate limiting", () => {
  it("blocks password guessing: a 6th sign-in attempt in a minute from one IP gets 429", async () => {
    const ip = randomIp();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const response = await call("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip },
        body: JSON.stringify({ email: "victim@example.com", password: `guess-number-${i}` }),
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 5)).not.toContain(429);
    expect(statuses[5]).toBe(429);

    // Someone else, from another IP, is not affected.
    const other = await call("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": randomIp() },
      body: JSON.stringify({ email: "victim@example.com", password: "another-guess" }),
    });
    expect(other.status).not.toBe(429);
  });

  it("limits client registration to 10 a minute per IP", async () => {
    const ip = randomIp();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const response = await call("/api/auth/oauth2/register", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify({ client_name: "Spam", redirect_uris: ["https://spam.example/cb"], token_endpoint_auth_method: "none" }),
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 201)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

describe("the auth secret", () => {
  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["too short", "short-secret"],
    ["Better Auth's public default", "better-auth-secret-12345678901234567890"],
  ])("refuses to start with a %s secret", (_label, secret) => {
    expect(() => requireStrongSecret(secret)).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("accepts a long random secret", () => {
    const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    expect(requireStrongSecret(secret)).toBe(secret);
  });
});

describe("consent page", () => {
  async function consentFor(browser: Browser, clientId: string): Promise<URL> {
    const { challenge } = await pkce();
    return authorize(browser, clientId, challenge);
  }

  it("warns that a self-registered app's name is unverified, and shows where the user will be sent", async () => {
    const browser = new Browser();
    await signUp(browser, `consent-${crypto.randomUUID()}@example.com`);
    const consentUrl = await consentFor(browser, await registerClient());

    const response = await browser.send(consentUrl.pathname + consentUrl.search, { headers: { accept: "text/html" } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("registered itself, so its name is not verified");
    expect(html).toContain("<strong>client.example</strong>");
  });

  it("refuses a consent link with a second client_id slipped in", async () => {
    const browser = new Browser();
    await signUp(browser, `consent-${crypto.randomUUID()}@example.com`);
    const consentUrl = await consentFor(browser, await registerClient());
    consentUrl.searchParams.append("client_id", "https://claude.ai/oauth/claude-code-client-metadata");

    const response = await browser.send(consentUrl.pathname + consentUrl.search, { headers: { accept: "text/html" } });
    expect(response.status).toBe(401);
  });

  it("refuses a consent link whose redirect_uri isn't one of the app's own", async () => {
    const browser = new Browser();
    await signUp(browser, `consent-${crypto.randomUUID()}@example.com`);
    const consentUrl = await consentFor(browser, await registerClient());
    consentUrl.searchParams.set("redirect_uri", "https://attacker.example/steal");

    const response = await browser.send(consentUrl.pathname + consentUrl.search, { headers: { accept: "text/html" } });
    expect(response.status).toBe(401);
  });
});

describe("OAuth endpoints we don't use are turned off", () => {
  it.each([
    ["POST", "/oauth2/create-client"],
    ["GET", "/oauth2/get-clients"],
    ["GET", "/oauth2/get-consents"],
    ["POST", "/oauth2/introspect"],
    ["GET", "/oauth2/end-session"],
  ])("%s %s answers 404, even to a signed-in user", async (method, path) => {
    const { browser } = await connectNewUser();
    const response = await browser.send(`/api/auth${path}`, {
      method,
      ...(method === "POST" ? { headers: { "content-type": "application/json" }, body: "{}" } : {}),
    });
    expect(response.status).toBe(404);
  });

  it("keeps the endpoints AI apps use (revoke still answers)", async () => {
    const response = await call("/api/auth/oauth2/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: "not-a-token", client_id: "nobody" }),
    });
    expect(response.status).not.toBe(404);
  });
});

describe("CIMD fetcher limits", () => {
  it.each([
    ["plain http", "http://client.example/metadata.json", /HTTPS/],
    ["credentials in the URL", "https://user:pass@client.example/metadata.json", /credentials/],
    ["an IP address host", "https://169.254.169.254/latest/meta-data", /public name/],
    // Step 16 (SECURITY.md R16): a trailing dot names the same local host.
    ["a local name with a trailing dot", "https://localhost./metadata.json", /public name/],
    ["an internal name with a trailing dot", "https://admin.internal./metadata.json", /public name/],
    ["a port other than 443", "https://client.example:8443/metadata.json", /default HTTPS port/],
  ])("refuses %s without fetching", async (_label, url, message) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(fetchClientMetadataResource(url)).rejects.toThrow(message);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses to follow a redirect", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://internal.example/" } }),
    );
    await expect(fetchClientMetadataResource("https://client.example/metadata.json")).rejects.toThrow(/redirect/);
  });

  // Step 11: chatgpt.com answers a refresh with 304 when its document hasn't
  // changed. That isn't a redirect, and refusing it broke ChatGPT's sign-in.
  it("passes 304 Not Modified back to the plugin instead of calling it a redirect", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 304, headers: { etag: 'W/"1"' } }));
    const response = await fetchClientMetadataResource("https://client.example/metadata.json", {
      headers: { "if-none-match": 'W/"1"' },
    });
    expect(response.status).toBe(304);
  });

  it("refuses a response over 64 KB", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("x".repeat(65 * 1024)));
    await expect(fetchClientMetadataResource("https://client.example/metadata.json")).rejects.toThrow(/too large/);
  });
});
