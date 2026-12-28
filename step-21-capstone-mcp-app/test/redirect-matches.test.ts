// The consent page's check of a return address (src/auth/pages.ts): exact,
// except that a loopback address may use any port (RFC 8252, section 7.3),
// which is how Claude Code signs in.

import { describe, expect, it } from "vitest";
import { redirectMatches } from "../src/auth/pages";

describe("redirectMatches", () => {
  it("accepts the registered address itself", () => {
    expect(redirectMatches("https://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback")).toBe(true);
  });

  it("accepts any port on a registered loopback address, as Claude Code uses", () => {
    expect(redirectMatches("http://localhost/callback", "http://localhost:54321/callback")).toBe(true);
    expect(redirectMatches("http://127.0.0.1/callback", "http://127.0.0.1:8080/callback")).toBe(true);
    expect(redirectMatches("http://[::1]/callback", "http://[::1]:3000/callback")).toBe(true);
  });

  it("refuses a different host, path, scheme or query, even on loopback", () => {
    expect(redirectMatches("http://localhost/callback", "http://127.0.0.1:54321/callback")).toBe(false);
    expect(redirectMatches("http://localhost/callback", "http://localhost:54321/other")).toBe(false);
    expect(redirectMatches("http://localhost/callback", "https://localhost:54321/callback")).toBe(false);
    expect(redirectMatches("http://localhost/callback", "http://localhost:54321/callback?next=x")).toBe(false);
    expect(redirectMatches("http://localhost/callback", "http://user@localhost:54321/callback")).toBe(false);
  });

  it("never relaxes the port for a web address", () => {
    expect(redirectMatches("https://chatgpt.com/connector_platform_oauth_redirect", "https://chatgpt.com:8443/connector_platform_oauth_redirect")).toBe(false);
    expect(redirectMatches("http://app.example.com/callback", "http://app.example.com:8080/callback")).toBe(false);
    expect(redirectMatches("https://claude.ai/api/mcp/auth_callback", "https://attacker.example/steal")).toBe(false);
  });
});
