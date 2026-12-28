// Which web pages may call /mcp from a person's browser.

import { describe, expect, it } from "vitest";
import { call } from "./helpers/oauth";

// ChatGPT makes part of the connection from the user's browser on
// chatgpt.com. Its CORS preflight must pass, or the browser reports "Failed to
// fetch" after sign-in. Any other site stays refused.
describe("browser pages calling /mcp", () => {
  const preflight = (origin: string) =>
    call("/mcp", {
      method: "OPTIONS",
      headers: {
        host: "localhost:8787",
        origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization, content-type, mcp-protocol-version",
      },
    });

  it.each(["https://chatgpt.com", "https://claude.ai", "http://localhost:6274"])("lets %s through the preflight", async (origin) => {
    const response = await preflight(origin);
    expect(response.status, origin).toBeLessThan(300);
    expect(response.headers.get("access-control-allow-origin")).toBeTruthy();
  });

  it("still refuses any other site", async () => {
    const response = await preflight("https://evil.example");
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("Invalid Origin");
  });

  it("still needs a token, from an allowed site too", async () => {
    const response = await call("/mcp", {
      method: "POST",
      headers: { host: "localhost:8787", origin: "https://chatgpt.com", "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
  });
});
