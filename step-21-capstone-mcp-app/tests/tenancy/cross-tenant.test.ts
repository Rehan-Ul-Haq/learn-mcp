// The cross-tenant suite: act as one company and try every way to reach
// another. A test passes only if the attempt FAILS.
//
// Two new companies on your step-21-dev branch, each with stock, suppliers,
// orders, settings and people of its own, attacked in both directions through the
// real sign-in and a real MCP client. They share some product codes, a supplier's
// name and an order number, so an answer from the wrong company would show.
// Every tool, table and resource added later must be added
// here too: the lists below fail until it is.

import type { Client } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SampleName, SAMPLES } from "../../scripts/seed-data";
import { forTenant } from "../../src/db/tenant";
import { RULES_URI } from "../../src/skills/source";
import { callConfirmed, confirmationToken } from "../../test/helpers/confirm";
import { requireConnector, withOwnerDb } from "../../test/helpers/db";
import { deleteCompanies, seed, TENANT_TABLES as TABLES } from "../../test/helpers/inventory";
import { addMember, connectBrowser, type Connection, connectMemberOf, connectNewUser, createCompany, mcpClient } from "../../test/helpers/oauth";

interface Company {
  manager: Connection;
  attacker: Connection; // another manager, because each person has 20 changes a minute
  staff: Connection;
  managerEmail: string;
  sample: SampleName;
  orders: string[]; // their numbers
  currency: string; // no other company here uses it, so seeing it elsewhere is a leak
}
let indus: Company;
let margalla: Company;

async function withClient<T>(user: Connection, work: (client: Client) => Promise<T>): Promise<T> {
  const client = await mcpClient(user.accessToken);
  try {
    return await work(client);
  } finally {
    await client.close();
  }
}

async function company(currency: string, sample: SampleName): Promise<Company> {
  const managerEmail = `manager-${crypto.randomUUID()}@example.com`;
  const manager = await connectNewUser(managerEmail);
  const staff = await connectMemberOf(manager.orgId);
  const saved = await withClient(manager, (client) => callConfirmed(client, "update_company_settings", { currency, approval_limit: 4321 }));
  expect(saved.isError, JSON.stringify(saved)).toBeFalsy();
  const rule = `Only ${currency} may buy on credit`;
  const ruled = await withClient(manager, (client) => callConfirmed(client, "update_reorder_rules", { rules: [rule] }));
  expect(ruled.isError, JSON.stringify(ruled)).toBeFalsy();
  await seed(manager.orgId, sample); // the settings above stay
  const attacker = await connectMemberOf(manager.orgId, undefined, "manager");
  const orders = await withOwnerDb((db) => db.query<{ order_no: string }>("SELECT order_no FROM purchase_orders WHERE org_id = $1", [manager.orgId]));
  await withOwnerDb((db) =>
    db.query(
      `INSERT INTO order_reminders (org_id, order_id, kind, counted_from, days, result, sent)
       SELECT org_id, order_id, 'waiting', raised_on, 1, 'sent', 1 FROM purchase_orders WHERE org_id = $1 AND status = 'awaiting_approval'`,
      [manager.orgId],
    ),
  );
  return { manager, attacker, staff, managerEmail, sample, orders: orders.rows.map((row) => row.order_no), currency };
}

// What only this company has: names, contacts, notes and order numbers. What
// both have (Saddar Wholesale, an order number) can't show a leak.
function onlyIn(company: Company, other: Company): string[] {
  const facts = ({ sample, orders }: Company) => {
    const { products, suppliers, orders: raised } = SAMPLES[sample];
    const notes = [...suppliers, ...raised].map((row) => (row as { notes?: string }).notes);
    return [...orders, ...products.flatMap((p) => [p.name, p.code]), ...suppliers.flatMap((s) => [s.name, s.email, s.phone]), ...notes].filter((f) => f !== undefined);
  };
  const theirs = new Set(facts(other));
  return facts(company).filter((fact) => !theirs.has(fact));
}

// Everything the company has in the business tables, as one value to compare.
const snapshot = (company: Company) =>
  withOwnerDb(async (db) => {
    const all: Record<string, unknown[]> = {};
    for (const table of TABLES.filter((t) => t !== "audit_log" && t !== "used_confirmations")) {
      all[table] = (await db.query(`SELECT to_jsonb(t)::text AS row FROM ${table} AS t WHERE org_id = $1 ORDER BY 1`, [company.manager.orgId])).rows;
    }
    return all;
  });

// Every piece of text in a tool's arguments, longest first.
const typedIn = (value: unknown): string[] =>
  (typeof value === "object" && value !== null ? Object.values(value).flatMap(typedIn) : [String(value)]).sort((a, b) => b.length - a.length);

beforeAll(async () => {
  requireConnector();
  [indus, margalla] = await Promise.all([company("XTS", "hardware"), company("XXX", "electronics")]);
}, 90_000);

afterAll(async () => {
  await deleteCompanies([indus, margalla].filter(Boolean).map((c) => c.manager.orgId));
});

describe.each([
  ["Indus", "Margalla", () => [indus, margalla] as const],
  ["Margalla", "Indus", () => [margalla, indus] as const],
])("%s can't reach %s", { timeout: 180_000 }, (_attacker, _victim, sides) => {
  it("through any tool, even by naming its people, products, suppliers and orders", async () => {
    const [attacker, victim] = sides();
    const secret = onlyIn(victim, attacker);
    expect(secret.length).toBeGreaterThan(40);
    const theirs = SAMPLES[victim.sample];
    const code = theirs.products.find((p) => secret.includes(p.code))!.code;
    const supplier = theirs.suppliers.find((s) => secret.includes(s.name))!.name;
    const order_no = victim.orders.find((no) => secret.includes(no))!;
    const shared = attacker.orders.find((no) => victim.orders.includes(no))!; // both have an order with this number
    const before = await snapshot(victim);
    const attempts: Record<string, Record<string, unknown>[]> = {
      whoami: [{}],
      get_company_settings: [{}],
      update_company_settings: [{ time_zone: "Asia/Karachi" }],
      list_company_members: [{}, { limit: 100 }],
      invite_member: [{ email: victim.managerEmail }],
      remove_member: [{ email: victim.managerEmail }],
      list_audit_log: [{ days: 30, limit: 50 }],
      get_reorder_review: [{}],
      update_reorder_rules: [{ rules: ["Buy only on Mondays"] }],
      open_reorder_form: [{}, { supplier }, { items: [{ product: code }] }],
      show_inventory_dashboard: [{ parts: ["overview", "running_low", "stock_value", "waiting_approval", "late_deliveries", "most_used"], days: 90 }],
      list_stock: [{ limit: 50 }, { search: code }, { supplier }],
      get_product: [{ product: code }, { product: "CBL-015" }],
      list_suppliers: [{ limit: 50 }, { search: supplier }, { product: code }],
      list_purchase_orders: [{ status: "all", limit: 50 }, { status: "all", supplier }, { status: "all", product: code }],
      get_purchase_order: [{ order_no }, { order_no: shared }],
      record_stock_movement: [{ kind: "returned", items: [{ product: code, quantity: 1 }] }],
      create_purchase_order: [{ supplier, items: [{ product: code, quantity: 100 }] }],
      mark_purchase_order_sent: [{ order_no }],
      receive_purchase_order: [{ order_no, delivery_ref: "ATTACK-1" }],
      approve_purchase_order: [{ order_no }],
      cancel_purchase_order: [{ order_no, reason: "attack" }],
      correct_stock: [{ product: code, counted: 0, reason: "attack" }],
      // Last, because the attacker's own company then has things with these names.
      import_list: [{ list: "stock_count", csv: `code,counted\n${code},0` }, { list: "supplier_prices", csv: `supplier,code,unit_cost,min_order,supplier_code\n${supplier},CBL-015,1,1,` }],
      save_product: [{ code, name: "Taken over", unit: "piece" }],
      save_supplier: [{ name: supplier, email: "attacker@evil.example" }],
    };
    // Naming another company's thing is answered as if it didn't exist.
    const refused = ["remove_member", "record_stock_movement", "create_purchase_order", "mark_purchase_order_sent", "receive_purchase_order", "approve_purchase_order", "cancel_purchase_order", "correct_stock", "import_list"];
    const secrets = [...secret, victim.manager.orgId, victim.manager.userId, victim.staff.userId, victim.managerEmail, victim.currency];
    const answers: string[] = [];
    await withClient(attacker.attacker, async (client) => {
      // A new tool must be attacked here too, or this fails.
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(Object.keys(attempts).sort());
      for (const [name, calls] of Object.entries(attempts)) {
        for (const args of calls) {
          const result = await callConfirmed(client, name, args);
          let text = JSON.stringify([result.content, result.structuredContent]);
          answers.push(text);
          // What the attacker typed may be repeated back. Only new text is a leak.
          for (const typed of typedIn(args)) text = text.replaceAll(typed, "").replaceAll(JSON.stringify(typed).slice(1, -1), "");
          for (const typed of [code, supplier, order_no]) if (JSON.stringify(args).includes(typed)) text = text.replaceAll(typed, "");
          expect(secrets.filter((s) => text.includes(s)), `${name} ${JSON.stringify(args)}`).toEqual([]);
          if (refused.includes(name)) expect(result.isError, `${name}: ${text}`).toBe(true);
        }
      }
    });
    // The control: the tools do return the attacker's own data.
    expect(answers.join()).toContain(attacker.currency);
    for (const own of onlyIn(attacker, victim).slice(0, 5)) expect(answers.join()).toContain(own);
    // Nothing of the victim's changed, to the last column.
    expect(await snapshot(victim)).toEqual(before);
    // And the person they tried to remove is still a manager there.
    const me = await withClient(victim.manager, (client) => client.callTool({ name: "whoami", arguments: {} }));
    expect(me.structuredContent).toMatchObject({ companyId: victim.manager.orgId, role: "manager" });
  });

  it("with the WHERE clause removed (row-level security alone)", async () => {
    const [attacker, victim] = sides();
    for (const table of TABLES) {
      // The control, as the owner: the victim has rows here to be found.
      const theirs = await withOwnerDb(async (db) => (await db.query(`SELECT 1 FROM ${table} WHERE org_id = $1 LIMIT 1`, [victim.manager.orgId])).rowCount);
      expect(theirs, `${table}: rows to protect`).toBe(1);
      const seen = await forTenant({ orgId: attacker.manager.orgId }, async (db) =>
        (await db.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${table}`)).rows.map((r) => r.org_id),
      );
      expect(seen.filter((c) => c !== attacker.manager.orgId), table).toEqual([]);
    }
  });

  it("by writing into it, or changing or deleting its rows", async () => {
    const [attacker, victim] = sides();
    const as = { orgId: attacker.manager.orgId };
    const insert = forTenant(
      as,
      (db) => db.query("INSERT INTO audit_log (org_id, actor, action, outcome) VALUES ($1, 'attacker', 'whoami', 'ok')", [victim.manager.orgId]),
      { write: true },
    );
    await expect(insert).rejects.toMatchObject({ code: "42501" }); // refused by the policy
    const supplier = forTenant(as, (db) => db.query("INSERT INTO suppliers (org_id, name) VALUES ($1, 'attacker')", [victim.manager.orgId]), { write: true });
    await expect(supplier).rejects.toMatchObject({ code: "42501" });
    const touched = await forTenant(
      as,
      async (db) => [
        (await db.query("UPDATE company_settings SET approval_limit = 0 WHERE org_id = $1", [victim.manager.orgId])).rowCount,
        (await db.query("DELETE FROM used_confirmations WHERE org_id = $1", [victim.manager.orgId])).rowCount,
        (await db.query("UPDATE products SET name = 'x' WHERE org_id = $1", [victim.manager.orgId])).rowCount,
        (await db.query("UPDATE suppliers SET notes = 'x' WHERE org_id = $1", [victim.manager.orgId])).rowCount,
        (await db.query("UPDATE supplier_products SET unit_cost = 0 WHERE org_id = $1", [victim.manager.orgId])).rowCount,
        (await db.query("UPDATE purchase_orders SET expected_on = now() WHERE org_id = $1", [victim.manager.orgId])).rowCount,
      ],
      { write: true },
    );
    expect(touched).toEqual([0, 0, 0, 0, 0, 0]); // to this transaction, those rows don't exist
    const settings = await withClient(victim.staff, (client) => client.callTool({ name: "get_company_settings", arguments: {} }));
    expect(settings.structuredContent).toMatchObject({ currency: victim.currency, approval_limit: 4321 });
  });

  it("with a confirmation the other company was given", async () => {
    const [attacker, victim] = sides();
    const args = { approval_limit: 999_999 };
    const asked = await withClient(victim.manager, (client) => client.callTool({ name: "update_company_settings", arguments: args }));
    const confirmation = confirmationToken(asked);
    expect(confirmation).toBeDefined();
    const stolen = await withClient(attacker.manager, (client) => client.callTool({ name: "update_company_settings", arguments: { ...args, confirmation } }));
    expect(stolen.isError).toBe(true);
    expect(JSON.stringify(stolen.content)).toContain("issued for a different request");
  });

  it("through a resource or a prompt", async () => {
    const [attacker, victim] = sides();
    await withClient(attacker.manager, async (client) => {
      expect(client.getServerCapabilities()?.prompts).toBeUndefined();
      // The only resources are the screens, and a screen holds no company's data.
      const { resources } = await client.listResources();
      expect(resources.length).toBeGreaterThan(0);
      for (const { uri } of resources) {
        expect(uri).toMatch(/^ui:\/\/stockroom\/[a-z-]+\.html$/);
        const page = JSON.stringify((await client.readResource({ uri })).contents);
        expect([...onlyIn(victim, attacker), victim.manager.orgId].filter((s) => page.includes(s)), uri).toEqual([]);
      }
      for (const uri of [`ui://stockroom/stock-table.html?org=${victim.manager.orgId}`, `stock://${victim.manager.orgId}/1`]) {
        await expect(client.readResource({ uri }), uri).rejects.toThrow();
      }
    });
  });

  it("through a skill", async () => {
    const [attacker, victim] = sides();
    const client = await mcpClient(attacker.manager.accessToken);
    try {
      const skills = new SkillsClient(client);
      let seen = "";
      for (const { uri } of (await skills.list()).skills) {
        const { skill } = await skills.get(uri);
        seen += JSON.stringify(skill) + (await skills.read(skill)).text;
      }
      expect(seen).toContain("reorder-rules");
      expect([...onlyIn(victim, attacker), victim.manager.orgId, victim.currency].filter((s) => seen.includes(s))).toEqual([]);
      for (const uri of [`${RULES_URI}?org=${victim.manager.orgId}`, `skill://${victim.manager.orgId}/reorder-rules/SKILL.md`]) {
        await expect(skills.get(uri), uri).rejects.toThrow();
        await expect(client.readResource({ uri }), uri).rejects.toThrow();
      }
    } finally {
      await client.close();
    }
  });

  it("by switching to it without belonging to it", async () => {
    const [, victim] = sides();
    const outsider = await connectNewUser();
    const response = await outsider.browser.send("/api/auth/organization/set-active", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: victim.manager.orgId }),
    });
    expect(response.ok).toBe(false);
    // Even with the session's company forced to it, a new connection isn't.
    await env.AUTH_DB.prepare("UPDATE session SET activeOrganizationId = ? WHERE userId = ?").bind(victim.manager.orgId, outsider.userId).run();
    expect((await connectBrowser(outsider.browser, outsider.userId)).orgId).toBe(outsider.orgId);
  });

  it("after being removed from it, with a token that is still valid", async () => {
    const [, victim] = sides();
    const former = await connectMemberOf(victim.manager.orgId);
    const settings = () => withClient(former, (client) => client.callTool({ name: "get_company_settings", arguments: {} }));
    expect((await settings()).isError).toBeFalsy(); // the control: allowed until removed
    await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?").bind(victim.manager.orgId, former.userId).run();
    await expect(settings()).rejects.toThrow();
  });
});

describe("one person in two companies", { timeout: 60_000 }, () => {
  it("each connection works in its own company, with the role held there", async () => {
    // A manager of their own company, and staff in Indus.
    const own = await connectNewUser();
    await addMember(indus.manager.orgId, own.userId, "staff");
    const inIndus = await connectBrowser(own.browser, own.userId, indus.manager.orgId);
    expect(inIndus.userId).toBe(own.userId);

    const read = (user: Connection) => withClient(user, (client) => client.callTool({ name: "get_company_settings", arguments: {} }));
    expect((await read(own)).structuredContent).toMatchObject({ currency: "PKR" });
    expect((await read(inIndus)).structuredContent).toMatchObject({ currency: indus.currency });

    // Being a manager at home gives nothing at Indus.
    const change = await withClient(inIndus, (client) => client.callTool({ name: "update_company_settings", arguments: { currency: "USD" } }));
    expect(JSON.stringify(change.content)).toContain("Forbidden (403)");

    // And a second company of their own starts empty.
    const second = await connectBrowser(own.browser, own.userId, await createCompany(own.userId, "Second Company"));
    expect((await read(second)).structuredContent).toMatchObject({ currency: "PKR", approval_limit: 0 });
  });
});
