// The limit on how often one person may call the server
// (src/security/rate-limit.ts), through a real MCP client.

import { describe, expect, it } from "vitest";
import { checkLimit, WRITE_LIMIT } from "../src/security/rate-limit";
import { type Connection, connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";

const freshUser = () => ({ orgId: `org_${crypto.randomUUID().slice(0, 8)}`, userId: `user_${crypto.randomUUID().slice(0, 8)}` });

// Uses up a user's changes for this minute, as many quick calls would.
async function useAllWrites(user: { orgId: string; userId: string }): Promise<void> {
  for (let i = 0; i < WRITE_LIMIT; i++) expect(await checkLimit(user, "write"), `call ${i + 1}`).toBeNull();
}

async function callTool(user: Connection, name: string, args: Record<string, unknown> = {}) {
  const client = await mcpClient(user.accessToken);
  try {
    const result = await client.callTool({ name, arguments: args });
    return { isError: result.isError === true, text: JSON.stringify(result.content), meta: result._meta };
  } finally {
    await client.close();
  }
}

describe("checkLimit", () => {
  it(`allows ${WRITE_LIMIT} changes a minute, then refuses, saying nothing was changed`, async () => {
    const user = freshUser();
    await useAllWrites(user);
    const refused = await checkLimit(user, "write");
    expect(refused).toMatchObject({ isError: true, _meta: { "com.stockroom/outcome": "rate_limited" } });
    expect(JSON.stringify(refused)).toContain("Nothing was changed");
  });

  it("counts each person apart, and the same person apart in each company; reads apart from changes", async () => {
    const ana = freshUser();
    await useAllWrites(ana);
    expect(await checkLimit({ ...ana, userId: "user_colleague" }, "write")).toBeNull();
    expect(await checkLimit({ ...ana, orgId: "org_other" }, "write")).toBeNull();
    expect(await checkLimit(ana, "read")).toBeNull();
  });
});

describe("through a tool call", { timeout: 60_000 }, () => {
  it("refuses a change before the tool runs, for that person only, and still lets them read", async () => {
    const ana = await connectNewUser();
    const bilal = await connectMemberOf(ana.orgId, undefined, "manager");
    await useAllWrites(ana);
    const email = `invited-${crypto.randomUUID()}@example.com`;

    const refused = await callTool(ana, "invite_member", { email });
    expect(refused).toMatchObject({ isError: true, meta: { "com.stockroom/outcome": "rate_limited" } });
    expect(refused.text).toContain("Rate limit reached");
    expect((await callTool(ana, "whoami")).isError).toBe(false);
    expect((await callTool(bilal, "invite_member", { email })).isError).toBe(false);
  });

  it("counts calls that staff aren't allowed to make too: the limit comes before the 403", async () => {
    const ana = await connectNewUser();
    const bilal = await connectMemberOf(ana.orgId);
    await useAllWrites(bilal);
    const result = await callTool(bilal, "invite_member", { email: "someone@example.com" });
    expect(result.text).toContain("Rate limit reached");
    expect(result.text).not.toContain("Forbidden (403)");
  });
});
