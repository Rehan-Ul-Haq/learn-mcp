// bulk_import_orders and get_import_status, called the way Claude or ChatGPT
// calls them, against your step-20-dev branch. Here the messages go through
// the real local queue: bulk_import_orders sends them, and the local runtime
// delivers them to this same Worker's queue() handler a few seconds later,
// as Cloudflare would. get_import_status is polled until the import finishes.
//
// It writes, so the admin's own new company gets a tiny catalogue, made as
// the owner before the tests and deleted after them.

import type { Client } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { connectMemberOf, connectNewUser, type Connection, mcpClient } from "./helpers/oauth";
import { putOnPlan } from "./helpers/plan";
import { callConfirmed } from "./helpers/confirm";

type Result = Awaited<ReturnType<Client["callTool"]>>;
type Status = {
  import_id: string;
  status: string;
  status_reason: string | null;
  finished: boolean;
  total_rows: number;
  rows_done: number;
  rows_failed: number;
  rows_pending: number;
  orders_created: number;
  failed_rows: { row: number; order_ref: string; reason: string }[];
  failure_summary: { problem: string; label: string; rows: number }[];
};

const HEADER = "order_ref,order_date,customer,product,quantity";
const textOf = (result: Result) => (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");

// The imports a user started in a company, as the owner sees them.
const importsBy = (orgId: string, userId: string) =>
  withOwnerDb(async (db) =>
    (await db.query<{ import_id: string; total_rows: number; total_orders: number; status: string }>(
      "SELECT import_id, total_rows, total_orders, status FROM order_imports WHERE org_id = $1 AND started_by = $2",
      [orgId, userId],
    )).rows,
  );

describe("bulk_import_orders and get_import_status", { timeout: 60_000 }, () => {
  let admin: Connection;
  let client: Client;
  const others: Client[] = [];

  beforeAll(async () => {
    requireConnector();
    admin = await connectNewUser(); // the admin of their own new company
    await putOnPlan(admin.orgId);
    await withOwnerDb(async (db) => {
      await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Test Staples')", [admin.orgId]);
      await db.query(
        `INSERT INTO products (org_id, category_id, name, list_price)
         SELECT $1::text, category_id, p.name, p.price
           FROM categories, (VALUES ('Basmati Rice 5kg', 1500.00), ('Green Tea', 300.00)) AS p(name, price)
          WHERE org_id = $1`,
        [admin.orgId],
      );
      await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Test Mart', 'buyer@testmart.example', 'Lahore')", [
        admin.orgId,
      ]);
    });
    client = await mcpClient(admin.accessToken);
  }, 60_000);

  afterAll(async () => {
    await Promise.all([client, ...others].map((c) => c?.close()));
    if (!admin) return;
    await withOwnerDb(async (db) => {
      for (const table of ["event_outbox", "order_imports", "orders", "products", "categories", "customers"]) {
        await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [admin.orgId]);
      }
    });
  });

  // Step 16: an import needs the person's confirmation (test/helpers/confirm.ts).
  const importCsv = (c: Client, csv: string) => callConfirmed(c, "bulk_import_orders", { csv });
  const status = (c: Client, args: Record<string, unknown> = {}) => c.callTool({ name: "get_import_status", arguments: args });

  // Asks for the import's status until it has finished, as the model is told
  // to (waiting between calls), or gives up after 25 seconds.
  async function waitUntilFinished(importId: string): Promise<Status> {
    const deadline = Date.now() + 25_000;
    for (;;) {
      const result = await status(client, { import_id: importId });
      expect(result.isError, textOf(result)).toBeFalsy();
      const current = result.structuredContent as Status;
      if (current.finished) return current;
      if (Date.now() > deadline) throw new Error(`The import didn't finish in time: ${JSON.stringify(current)}`);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  it("lists the import as an adding, non-repeatable write, and the status as a safe read", async () => {
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.bulk_import_orders?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false, // the same CSV sent twice is imported twice
      openWorldHint: false,
    });
    expect(byName.get_import_status?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(Object.keys(byName.bulk_import_orders?.inputSchema.properties ?? {})).toEqual(["csv", "confirmation"]);
    expect(Object.keys(byName.get_import_status?.inputSchema.properties ?? {})).toEqual(["import_id"]);
    for (const name of ["bulk_import_orders", "get_import_status"]) {
      // No company or user argument can be smuggled in.
      expect(byName[name]?.inputSchema.additionalProperties, name).toBe(false);
    }
  });

  it("refuses a plain member with a clear 403, and records no import", async () => {
    const member = await connectMemberOf(admin.orgId);
    const memberClient = await mcpClient(member.accessToken);
    others.push(memberClient);
    const result = await importCsv(memberClient, `${HEADER}\nM-1,2024-06-15,buyer@testmart.example,Green Tea,1`);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Forbidden (403): only company admins can import orders, and your role in this company is "member"');
    expect(await importsBy(admin.orgId, member.userId)).toEqual([]);
  });

  it("refuses a CSV with the wrong header, queues nothing and records no import", async () => {
    const before = await importsBy(admin.orgId, admin.userId);
    const result = await importCsv(client, "ref,date,customer,product,qty\nH-1,2024-06-15,buyer@testmart.example,Green Tea,1");
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(`The first row must be exactly this header: ${HEADER}`);
    expect(textOf(result)).toContain("Nothing was imported.");
    expect(await importsBy(admin.orgId, admin.userId)).toEqual(before);
  });

  let importId = "";

  it("records the import, answers at once with its ID, and the queue saves the orders in the background", async () => {
    const csv = [
      HEADER,
      "S-1,2024-06-15,buyer@testmart.example,Basmati Rice 5kg,2",
      "S-1,2024-06-15,buyer@testmart.example,Green Tea,5",
      "S-2,2010-01-04,Test Mart,green tea,1",
      "S-3,2024-06-15,nobody@nowhere.example,Green Tea,1", // an unknown customer: fails on its own
    ].join("\r\n"); // as Excel saves it
    const result = await importCsv(client, csv);
    expect(result.isError, textOf(result)).toBeFalsy();
    const started = result.structuredContent as { import_id: string; rows_queued: number; orders_queued: number; messages_sent: number };
    expect(started).toEqual({ import_id: expect.any(String), rows_queued: 4, orders_queued: 3, messages_sent: 1 });
    importId = started.import_id;
    expect(textOf(result)).toContain(`get_import_status (import_id ${importId})`);
    expect(await importsBy(admin.orgId, admin.userId)).toContainEqual({ import_id: importId, total_rows: 4, total_orders: 3, status: "queued" });

    const done = await waitUntilFinished(importId);
    expect(done).toMatchObject({
      import_id: importId,
      status: "queued",
      status_reason: null,
      finished: true,
      total_rows: 4,
      rows_done: 3,
      rows_failed: 1,
      rows_pending: 0,
      orders_created: 2,
      failed_rows: [{ row: 5, order_ref: "S-3", reason: expect.stringContaining('no customer with the email or name "nobody@nowhere.example"') }],
    });
    // Failures counted by kind, so hundreds of failed rows still fit in a few lines.
    expect(done.failure_summary).toEqual([{ problem: "unknown_customer", label: "no customer with that email or name", rows: 1 }]);
  });

  it("shows the latest import when no ID is given", async () => {
    expect(importId, "needs the import from the test above").not.toBe("");
    const latest = await status(client);
    expect((latest.structuredContent as Status).import_id).toBe(importId);
    expect(textOf(latest)).toContain(`Import ${importId}: finished. 3 of 4 rows done (2 orders created), 1 failed, 0 pending.`);
  });

  it("hides the import from a colleague, even an admin, and from another company, with the same answer as an unused ID", async () => {
    expect(importId, "needs the import from the test above").not.toBe("");
    const colleague = await connectMemberOf(admin.orgId);
    await env.AUTH_DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?")
      .bind(admin.orgId, colleague.userId)
      .run();
    const outsider = await connectNewUser();
    const [colleagueClient, outsiderClient] = [await mcpClient(colleague.accessToken), await mcpClient(outsider.accessToken)];
    others.push(colleagueClient, outsiderClient);

    const unused = crypto.randomUUID();
    const answer = async (c: Client, id: string) => {
      const result = await status(c, { import_id: id });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      return textOf(result).replace(id, "<id>");
    };
    const notFound = await answer(client, unused);
    expect(notFound).toBe("You have no import with ID <id>. Check the ID bulk_import_orders gave you.");
    expect(await answer(colleagueClient, importId)).toBe(notFound);
    expect(await answer(outsiderClient, importId)).toBe(notFound);
    // Nor as their latest import.
    for (const c of [colleagueClient, outsiderClient]) {
      // Step 18: a normal answer, or the app shows "Failed" beside it.
      const none = await status(c);
      expect(none.isError ?? false).toBe(false);
      expect(none.structuredContent).toEqual({ started: false });
      expect(textOf(none)).toBe("You haven't started any imports yet. Use bulk_import_orders to start one.");
    }
  });
});
