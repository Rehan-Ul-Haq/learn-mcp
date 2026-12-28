// /mcp needs a valid token, and every request works out who is calling:
// the user and company from the verified token, the role from the database.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE, call, connectNewUser, mcpClient } from "./helpers/oauth";

// A raw MCP request, to look at the HTTP answer itself.
function rawMcp(headers: Record<string, string> = {}): Promise<Response> {
  return call("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
}

type WhoAmI = { userId: string; companyId: string; role: string; email: string };

async function whoami(accessToken: string): Promise<WhoAmI> {
  const client = await mcpClient(accessToken);
  try {
    const result = await client.callTool({ name: "whoami", arguments: {} });
    const me = result.structuredContent as WhoAmI;
    // Some clients give the model only the text, so the company ID must be there too.
    expect(JSON.stringify(result.content)).toContain(me.companyId);
    return me;
  } finally {
    await client.close();
  }
}

describe("no token, or a bad one", () => {
  it("answers 401 and points the client at our discovery metadata", async () => {
    const response = await rawMcp();
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
    // A browser-based client must be able to read that header.
    expect(response.headers.get("access-control-expose-headers")).toContain("www-authenticate");
  });

  it("refuses a token that isn't one of ours", async () => {
    const response = await rawMcp({ authorization: "Bearer not-a-real-token" });
    expect(response.status).toBe(401);
  });

  it("refuses a real token whose company was edited", async () => {
    const { accessToken } = await connectNewUser();
    const [header, payload, signature] = accessToken.split(".");
    const claims = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/")));
    claims.org_id = "someone-elses-company";
    const forged = btoa(JSON.stringify(claims)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

    const response = await rawMcp({ authorization: `Bearer ${header}.${forged}.${signature}` });
    expect(response.status).toBe(401);
  });
});

describe("with a valid token", () => {
  it("gives tools the user and the company from the token, and the role from the database", async () => {
    const { accessToken, userId, orgId } = await connectNewUser("ana@example.com");
    const me = await whoami(accessToken);
    expect(me).toMatchObject({ userId, companyId: orgId, role: "manager", email: "ana@example.com" });
  });

  it("sees a role change on the very next call, with the same token", async () => {
    const { accessToken, userId, orgId } = await connectNewUser();
    expect((await whoami(accessToken)).role).toBe("manager");

    await env.AUTH_DB.prepare("UPDATE member SET role = 'staff' WHERE userId = ? AND organizationId = ?")
      .bind(userId, orgId)
      .run();
    expect((await whoami(accessToken)).role).toBe("staff");
  });

  it("answers 403 once the user is removed from the company, even though the token is still valid", async () => {
    const { accessToken, userId, orgId } = await connectNewUser();
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(userId, orgId).run();

    const response = await rawMcp({ authorization: `Bearer ${accessToken}` });
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message).toContain("no longer a member");
  });
});
