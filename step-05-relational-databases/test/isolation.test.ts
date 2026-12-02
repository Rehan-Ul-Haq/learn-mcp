// Admin-only tools refuse members, and Better Auth's own HTTP routes can't be
// used to get around that. Every user here connects through the real OAuth
// flow (test/helpers/oauth.ts), so these tests go through the same token
// checks production uses. (Step 4's notes tests left with the notes; the
// sales data's company-isolation tests arrive with the sales tools.)

import { describe, expect, it } from "vitest";
import { ORGANIZATION_PATHS_DISABLED } from "../src/auth/options";
import { connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";

describe("list_company_members is for admins only", () => {
  it("lists the company's people for an admin", async () => {
    const ana = await connectNewUser();
    await connectMemberOf(ana.orgId);
    const client = await mcpClient(ana.accessToken);
    try {
      const result = await client.callTool({ name: "list_company_members", arguments: {} });
      expect(result.isError).toBeFalsy();
      const { members } = result.structuredContent as { members: Record<string, unknown>[] };
      expect(members.map((m) => m.role)).toEqual(["admin", "member"]);
      // Name, email, role and join date only: no user IDs.
      for (const member of members) expect(Object.keys(member).sort()).toEqual(["email", "joinedAt", "name", "role"]);
    } finally {
      await client.close();
    }
  });

  it("refuses a member with a clear 403-style error, and reads no data", async () => {
    const ana = await connectNewUser();
    const bilal = await connectMemberOf(ana.orgId);
    const client = await mcpClient(bilal.accessToken);
    try {
      const result = await client.callTool({ name: "list_company_members", arguments: {} });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      const [{ text }] = result.content as { type: string; text: string }[];
      expect(text).toContain("Forbidden (403)");
      expect(text).toContain('your role in this company is "member"');
      expect(text).not.toContain(ana.userId);
    } finally {
      await client.close();
    }
  });
});

describe("Better Auth's organization API is closed over HTTP", () => {
  // A member who signs in on our /sign-in page holds a session cookie. Without
  // this, they could list everyone in the company straight from Better Auth's
  // API, around the admin check in list_company_members.
  it.each(["list-members", "get-full-organization", "list-invitations", "get-active-member"])(
    "answers 404 to a member calling %s",
    async (endpoint) => {
      const ana = await connectNewUser();
      const bilal = await connectMemberOf(ana.orgId);
      const response = await bilal.browser.send(`/api/auth/organization/${endpoint}?organizationId=${ana.orgId}`);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(ana.userId);
    },
  );

  it("answers 404 to changes too, even from an admin", async () => {
    const ana = await connectNewUser();
    const bilal = await connectMemberOf(ana.orgId);
    for (const [endpoint, body] of [
      ["update-member-role", { memberId: bilal.userId, role: "admin", organizationId: ana.orgId }],
      ["remove-member", { memberIdOrEmail: bilal.userId, organizationId: ana.orgId }],
      ["create", { name: "Another Co", slug: `another-${crypto.randomUUID()}` }],
    ] as const) {
      const response = await ana.browser.send(`/api/auth/organization/${endpoint}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status, endpoint).toBe(404);
    }
  });

  it("keeps only set-active open (the company picker needs it)", () => {
    expect(ORGANIZATION_PATHS_DISABLED).toContain("/organization/list-members");
    expect(ORGANIZATION_PATHS_DISABLED).not.toContain("/organization/set-active");
  });
});
