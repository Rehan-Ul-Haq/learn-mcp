// A company's own settings and people: who may see and change them, and that
// nothing reaches another company. Users connect through the real sign-in flow.

import type { Client } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { tenantKey } from "../src/tenant/names";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { Browser, type Connection, connectBrowser, connectMemberOf, connectNewUser, createCompany, mcpClient, signUp } from "./helpers/oauth";
import { callConfirmed } from "./helpers/confirm";

type Result = { isError?: boolean; text: string; data: Record<string, unknown> };

async function callTool(user: Connection, name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const client: Client = await mcpClient(user.accessToken);
  try {
    // Step 16: completes a destructive tool's confirmation (test/helpers/confirm.ts).
    const result = await callConfirmed(client, name, args);
    return { isError: result.isError === true, text: JSON.stringify(result.content), data: (result.structuredContent ?? {}) as Record<string, unknown> };
  } finally {
    await client.close();
  }
}

const newEmail = () => `invited-${crypto.randomUUID()}@example.com`;
const emailOf = async (userId: string) =>
  (await env.AUTH_DB.prepare("SELECT email FROM user WHERE id = ?").bind(userId).first<{ email: string }>())!.email;
const accept = (browser: Browser, link: string) =>
  browser.send("/api/auth/organization/accept-invitation", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ invitationId: new URL(link).searchParams.get("id") }),
  });

describe("list_my_companies", () => {
  it("lists only the user's own companies, marks this connection's, and says to reconnect", async () => {
    const ana = await connectNewUser();
    const other = await connectNewUser();
    await createCompany(other.userId, "Somebody Else's Company");
    const bilal = await connectMemberOf(ana.orgId); // a member here, and admin of his own company

    const { data, text } = await callTool(bilal, "list_my_companies");
    const companies = data.companies as { role: string; current: boolean }[];
    expect(companies.map(({ role, current }) => ({ role, current }))).toEqual(
      expect.arrayContaining([
        { role: "admin", current: false },
        { role: "member", current: true },
      ]),
    );
    expect(companies).toHaveLength(2);
    expect(text).not.toContain("Somebody Else's");
    expect(text).toContain("connect it again");
  });
});

describe("admin-only tools", () => {
  it.each([
    ["update_company_settings", { currency: "USD" }],
    ["update_company_playbook", { monthly_target: 1000, product_terms: "Net 30", signoff_steps: ["Sales lead checks"] }],
    ["invite_member", { email: "someone@example.com" }],
    ["remove_member", { email: "someone@example.com" }],
  ])("%s refuses a member with a clear 403", async (name, args) => {
    const ana = await connectNewUser();
    const result = await callTool(await connectMemberOf(ana.orgId), name, args);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Forbidden (403)");
    expect(result.data).toEqual({});
  });
});

describe("a member's life: invited, joined, removed", () => {
  it("joins with the link, works in the company, and loses access on the next call after removal", async () => {
    const ana = await connectNewUser();
    const email = newEmail();
    const invited = await callTool(ana, "invite_member", { email: email.toUpperCase() });
    const link = invited.data.invite_link as string;

    const browser = new Browser();
    const userId = await signUp(browser, email);
    expect(await (await browser.send(link.replace(/^https?:\/\/[^/]+/, ""), { headers: { accept: "text/html" } })).text()).toContain("You'll join as");
    expect((await accept(browser, link)).status).toBe(200);
    expect((await accept(browser, link)).status).toBe(400); // the link works once

    const bilal = await connectBrowser(browser, userId, ana.orgId);
    expect((await callTool(bilal, "whoami")).data).toMatchObject({ companyId: ana.orgId, role: "member" });
    const refreshTokens = () =>
      env.AUTH_DB.prepare("SELECT count(*) AS n FROM oauthRefreshToken WHERE userId = ? AND referenceId = ?").bind(userId, ana.orgId).first("n");
    expect(await refreshTokens()).toBeGreaterThan(0);

    expect((await callTool(ana, "remove_member", { email })).isError).toBe(false);
    await expect(callTool(bilal, "whoami")).rejects.toThrow(); // the same token, refused with 403
    expect(await refreshTokens()).toBe(0); // and no way to get a new one
  });

  it("refuses the link to anyone but the invited email, and gives them no company name", async () => {
    const ana = await connectNewUser();
    const link = (await callTool(ana, "invite_member", { email: newEmail() })).data.invite_link as string;
    const stranger = await connectNewUser();
    expect((await accept(stranger.browser, link)).status).toBe(403);
    const page = await stranger.browser.send(link.replace(/^https?:\/\/[^/]+/, ""), { headers: { accept: "text/html" } });
    expect(page.status).toBe(404);
  });

  it("replaces the old link when someone is invited again", async () => {
    const ana = await connectNewUser();
    const email = newEmail();
    const first = (await callTool(ana, "invite_member", { email })).data.invite_link as string;
    const second = (await callTool(ana, "invite_member", { email })).data.invite_link as string;
    const browser = new Browser();
    await signUp(browser, email);
    expect((await accept(browser, first)).status).toBe(400);
    expect((await accept(browser, second)).status).toBe(200);
  });

  it("never removes the last admin", async () => {
    const ana = await connectNewUser();
    const result = await callTool(ana, "remove_member", { email: await emailOf(ana.userId) });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("only admin");
    expect((await callTool(ana, "whoami")).isError).toBe(false);
  });

  it("can't remove someone in another company, and answers as if they don't exist", async () => {
    const ana = await connectNewUser();
    const other = await connectNewUser();
    const theirs = await emailOf(other.userId);
    const nobody = newEmail();
    const a = await callTool(ana, "remove_member", { email: theirs });
    const b = await callTool(ana, "remove_member", { email: nobody });
    expect(a.isError).toBe(true);
    expect(a.text.replace(theirs, "X")).toBe(b.text.replace(nobody, "X"));
    expect((await callTool(other, "whoami")).isError).toBe(false);
  });
});

describe("company settings", { timeout: 60_000 }, () => {
  const cached = (user: Connection) => env.SETTINGS.get(tenantKey(user, "settings"));

  it("starts with defaults, changes only what is given, and keeps companies apart", async () => {
    requireConnector();
    const ana = await connectNewUser();
    const other = await connectNewUser();
    try {
      expect((await callTool(ana, "get_company_settings")).data).toEqual({ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 0, monthly_target: null });
      expect(await cached(ana)).not.toBeNull();

      const updated = await callTool(ana, "update_company_settings", { sales_threshold: 50000.5 });
      expect(updated.data).toEqual({ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000.5 });
      expect(await cached(ana)).toBeNull(); // cleared, so nobody reads the old value

      await callTool(ana, "update_company_settings", { currency: "USD" });
      const bilal = await connectMemberOf(ana.orgId); // any member may read
      expect((await callTool(bilal, "get_company_settings")).data).toEqual({ currency: "USD", fiscal_year_start_month: 7, sales_threshold: 50000.5, monthly_target: null });

      // Step 17: the target lives in the playbook, and the settings show it.
      await callTool(ana, "update_company_playbook", { monthly_target: 400000, product_terms: "", signoff_steps: [] });
      expect((await callTool(bilal, "get_company_settings")).data).toMatchObject({ monthly_target: 400000 });

      expect((await callTool(other, "get_company_settings")).data).toMatchObject({ currency: "PKR", sales_threshold: 0, monthly_target: null });
    } finally {
      await withOwnerDb(async (db) => {
        for (const table of ["company_settings", "company_playbook"]) await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [ana.orgId]);
      });
    }
  });

  it.each([{}, { currency: "rupees" }, { fiscal_year_start_month: 13 }, { sales_threshold: -1 }])("refuses %j", async (args) => {
    const ana = await connectNewUser();
    const refused = await callTool(ana, "update_company_settings", args).then((r) => r.isError, () => true);
    expect(refused).toBe(true);
  });
});
