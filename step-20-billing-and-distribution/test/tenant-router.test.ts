// The tenants table and the tenant router: each company's queries go to its
// own database, and a mistake never falls back to the shared one.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { databaseFor } from "../src/db/router";
import { forTenant } from "../src/db/tenant";
import { resolveTenant } from "../src/tenant/context";
import { requireConnector } from "./helpers/db";
import { connectMemberOf, connectNewUser, jwtPayload, mcpClient } from "./helpers/oauth";

function addTenant(orgId: string, tier: string, database: string) {
  return env.AUTH_DB.prepare("INSERT INTO tenants (org_id, tier, database_binding) VALUES (?, ?, ?)").bind(orgId, tier, database).run();
}

describe("the tenants table", () => {
  it("decides the tier and database, and a company with no row is shared", async () => {
    const { accessToken, orgId } = await connectNewUser();
    const resolve = () => resolveTenant(env.AUTH_DB, jwtPayload(accessToken));
    expect(await resolve()).toMatchObject({ ok: true, ctx: { tier: "shared", database: "HYPERDRIVE" } });

    await addTenant(orgId, "enterprise", "HYPERDRIVE_RETAILER");
    expect(await resolve()).toMatchObject({ ok: true, ctx: { tier: "enterprise", database: "HYPERDRIVE_RETAILER" } });
    // Free the database for the test below: it can belong to one company only.
    await env.AUTH_DB.prepare("DELETE FROM tenants WHERE org_id = ?").bind(orgId).run();
  });

  it("refuses an enterprise company on the shared database, and the reverse", async () => {
    const { orgId } = await connectNewUser();
    await expect(addTenant(orgId, "enterprise", "HYPERDRIVE")).rejects.toThrow("CHECK");
    await expect(addTenant(orgId, "shared", "HYPERDRIVE_OTHER")).rejects.toThrow("CHECK");
  });

  it("refuses to give two companies the same dedicated database", async () => {
    const [a, b] = [await connectNewUser(), await connectNewUser()];
    await addTenant(a.orgId, "enterprise", "HYPERDRIVE_ONE_OWNER");
    await expect(addTenant(b.orgId, "enterprise", "HYPERDRIVE_ONE_OWNER")).rejects.toThrow("UNIQUE");
  });
});

describe("the router", () => {
  it("returns each tier's own Hyperdrive", () => {
    expect(databaseFor({ database: "HYPERDRIVE" }).connectionString).toBe(env.HYPERDRIVE.connectionString);
    expect(databaseFor({ database: "HYPERDRIVE_RETAILER" }).connectionString).toBe(env.HYPERDRIVE_RETAILER.connectionString);
  });

  it.each(["HYPERDRIVE_GONE", "AUTH_DB", "BETTER_AUTH_SECRET", "constructor", ""])("refuses the name %j", (database) => {
    expect(() => databaseFor({ database })).toThrow("isn't set up correctly");
  });

  it("gives the user a clear error, through a real tool call, instead of using the shared database", async () => {
    const { accessToken, orgId } = await connectNewUser();
    await addTenant(orgId, "enterprise", "HYPERDRIVE_GONE");
    const client = await mcpClient(accessToken);
    try {
      const result = await client.callTool({ name: "list_orders", arguments: {} });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("isn't set up correctly");
    } finally {
      await client.close();
    }
  });
});

describe("with both databases connected", { timeout: 30_000 }, () => {
  it("reads the shared database for a shared company, and the dedicated one for an enterprise company", async () => {
    requireConnector("HYPERDRIVE");
    requireConnector("HYPERDRIVE_RETAILER");
    // The same company ID on both. Its orders exist only in the shared database.
    const orders = (database: string) =>
      forTenant({ orgId: "demo_indus_traders", database }, async (db) => {
        const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", ["demo_indus_traders"]);
        return rows[0].n;
      });
    expect(await orders("HYPERDRIVE")).toBeGreaterThan(0);
    expect(await orders("HYPERDRIVE_RETAILER")).toBe(0);
  });

  it("answers an enterprise company's tool call from its own database", async () => {
    requireConnector("HYPERDRIVE_RETAILER");
    // Its orders exist only in the dedicated dev database, loaded with:
    //   npm run db:seed -- retailer_test HYPERDRIVE_RETAILER
    const orgId = "retailer_test";
    await env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, 'Retailer', 'retailer-test', ?)")
      .bind(orgId, new Date().toISOString())
      .run();
    const { accessToken } = await connectMemberOf(orgId);
    const client = await mcpClient(accessToken);
    const countOrders = async () => {
      const result = await client.callTool({ name: "list_orders", arguments: { limit: 5 } });
      return (result.structuredContent as { orders: unknown[] }).orders.length;
    };
    try {
      expect(await countOrders()).toBe(0); // on the shared tier, where it has no data
      await addTenant(orgId, "enterprise", "HYPERDRIVE_RETAILER");
      expect(await countOrders()).toBe(5); // the same tool, the same token, its own database
    } finally {
      await client.close();
    }
  });
});
