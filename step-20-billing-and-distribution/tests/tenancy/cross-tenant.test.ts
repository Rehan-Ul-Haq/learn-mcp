// The cross-tenant suite: act as one company and try every way to reach
// another. A test passes only if the attempt FAILS.
//
// Two companies, one on each tier, attacked in both directions:
//   SHARED     in the shared database, next to other companies
//   DEDICATED  in its own database, loaded once with:
//              npm run db:seed -- retailer_test HYPERDRIVE_RETAILER
// The results are recorded in TENANCY.md.

import type { Client } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/db/tenant";
import { deliverEvent } from "../../src/events/delivery";
import { recordEvent } from "../../src/events/outbox";
import { userState } from "../../src/state/user-state-client";
import { encodeCursor } from "../../src/sales/orders";
import { QUESTION_NAMES } from "../../src/sales/questions";
import { tenantKey } from "../../src/tenant/names";
import { DASHBOARD_URI, ORDER_FORM_URI, ORDERS_TABLE_URI, PLAN_URI, SALES_CHART_URI, TASK_STATUS_URI } from "../../src/widgets/uris";
import { PLAYBOOK_URI, REVIEW_URI } from "../../src/skills/source";
import { requireConnector } from "../../test/helpers/db";
import { connectBrowser, connectMemberOf, connectNewUser, type Connection, mcpClient } from "../../test/helpers/oauth";
import { putOnPlan } from "../../test/helpers/plan";
import { rpc } from "../../test/helpers/tasks";
import { testWebhookSecret } from "../../test/helpers/webhooks";
import { callConfirmed } from "../../test/helpers/confirm";

const SHARED = { orgId: "demo_margalla_supplies", database: "HYPERDRIVE" };
const DEDICATED = { orgId: "retailer_test", database: "HYPERDRIVE_RETAILER" };
type Company = typeof SHARED;
const DIRECTIONS = [
  ["the shared company", "the dedicated company", SHARED, DEDICATED],
  ["the dedicated company", "the shared company", DEDICATED, SHARED],
] as const;

const TABLES = [
  "customers", "categories", "products", "orders", "order_items", "staging.flat_sales", "company_settings",
  "company_playbook", "policy_documents", "policy_passages", "order_imports", "order_import_rows", "sales_reports",
  "event_outbox", // step 15
];

// What a company really has, read as that company.
interface Facts {
  secrets: string[]; // text only this company has: seeing it elsewhere is a leak
  order: { id: string; no: string; date: string };
  customer: string;
  product: string;
}
const facts = new Map<Company, Facts>();
const admins = new Map<Company, Connection>();

async function read(company: Company): Promise<Facts & { all: string[] }> {
  return forTenant(company, async (db) => {
    const column = async (sql: string) => (await db.query<{ v: string }>(sql)).rows.map((r) => r.v);
    const customers = await column("SELECT email AS v FROM customers ORDER BY customer_id");
    const names = await column("SELECT name AS v FROM customers");
    const products = await column("SELECT name AS v FROM products ORDER BY product_id");
    const numbers = await column("SELECT order_no AS v FROM orders");
    const rules = await column("SELECT content AS v FROM policy_passages");
    const order = (
      await db.query<Facts["order"]>("SELECT order_id::text AS id, order_no AS no, to_char(order_date, 'YYYY-MM-DD') AS date FROM orders LIMIT 1")
    ).rows[0];
    // Examples in the schema's own comments are documentation, not company data.
    const comments = (await column("SELECT coalesce(string_agg(description, ' '), '') AS v FROM pg_description"))[0];
    const all = [...customers, ...names, ...products, ...numbers, ...rules].filter((text) => !comments.includes(text));
    return { all, secrets: [], order, customer: customers[0], product: products[0] };
  });
}

beforeAll(async () => {
  requireConnector("HYPERDRIVE");
  requireConnector("HYPERDRIVE_RETAILER");
  const [shared, dedicated] = [await read(SHARED), await read(DEDICATED)];
  for (const [company, mine, theirs] of [[SHARED, shared, dedicated], [DEDICATED, dedicated, shared]] as const) {
    const secrets = mine.all.filter((text) => !theirs.all.includes(text));
    expect(secrets.length, `${company.orgId} needs data of its own`).toBeGreaterThan(10);
    facts.set(company, {
      ...mine,
      secrets,
      customer: secrets.find((text) => text.includes("@"))!,
      product: theirs.all.includes(mine.product) ? secrets[0] : mine.product,
    });

    await env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
      .bind(company.orgId, `Company ${company.orgId}`, company.orgId.replaceAll("_", "-"), new Date().toISOString())
      .run();
    await putOnPlan(company.orgId);
    const admin = await connectMemberOf(company.orgId);
    await env.AUTH_DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?").bind(company.orgId, admin.userId).run();
    admins.set(company, admin);
  }
  await env.AUTH_DB.prepare("INSERT INTO tenants VALUES (?, 'enterprise', ?)").bind(DEDICATED.orgId, DEDICATED.database).run();
}, 120_000);

// The policy document the attacker saves, and how to list a company's documents.
const PLANTED = "xt-planted";
const documentsOf = (company: Company) =>
  forTenant(company, async (db) =>
    (await db.query<{ id: string }>("SELECT document_id AS id FROM policy_documents WHERE org_id = $1 ORDER BY 1", [company.orgId])).rows.map((r) => r.id),
  );

async function withClient<T>(
  user: Connection,
  work: (client: Client) => Promise<T>,
  options?: Parameters<typeof mcpClient>[1],
): Promise<T> {
  const client = await mcpClient(user.accessToken, options);
  try {
    return await work(client);
  } finally {
    await client.close();
  }
}
// A CSV field, quoted, so a name with a comma in it stays one field.
const csvField = (text: string) => `"${text.replaceAll('"', '""')}"`;
const emailOf = async (user: Connection) =>
  (await env.AUTH_DB.prepare("SELECT email FROM user WHERE id = ?").bind(user.userId).first<string>("email"))!;

describe.each(DIRECTIONS)("%s can't reach %s", { timeout: 240_000 }, (_attacker, _victim, attacker, victim) => {
  it("through any tool, even by naming its customers, products, orders and people", async () => {
    const target = facts.get(victim)!;
    const theirAdmin = await emailOf(admins.get(victim)!);
    // Step 13: a report in the victim's company, waiting to be built, whose
    // ID the attacker somehow learned.
    const victimReport = crypto.randomUUID();
    await forTenant(
      victim,
      (db) =>
        db.query(
          `INSERT INTO sales_reports (org_id, report_id, started_by, request_id, year, period_from, period_to)
           VALUES ($1, $2, $3, 'xt', 2024, date '2024-01-01', date '2025-01-01')`,
          [
          victim.orgId,
          victimReport,
          `xt-${victimReport.slice(0, 8)}`, // a new "user" each run (one running report per user)
        ]),
      { write: true },
    );
    const ranges = { limit: 50 };
    const attempts: Record<string, Record<string, unknown>[]> = {
      whoami: [{}],
      list_my_companies: [{}],
      list_company_members: [{}],
      // Step 16: the audit log, as far back and for every action.
      list_audit_log: [{ days: 30, limit: 50 }],
      describe_schema: [{}],
      answer_business_question: QUESTION_NAMES.map((question) => ({ question, ...ranges })),
      list_orders: [
        ranges,
        { ...ranges, customer: target.customer },
        { ...ranges, product: target.product },
        { ...ranges, cursor: encodeCursor({ d: target.order.date, n: target.order.no }) }, // a guessed order number
      ],
      get_sales_summary: ["month", "product", "customer"].map((group_by) => ({ group_by, ...(group_by === "month" ? {} : ranges) })),
      // Step 19: every part of the dashboard, over every date there is.
      show_dashboard: [
        ["kpi", "chart:trend", "chart:product", "chart:customer", "chart:category"],
        ["chart:city", "table:orders", "table:slow_products", "table:lapsed_customers", "table:repeat_customers"],
        ["table:price_changes", "table:draft", "report:import", "report:sales_report"],
      ].map((parts) => ({
        period: "custom", from: "2000-01-01", to: "2030-12-31",
        parts: parts.map((part) => part.split(":")).map(([type, show]) => ({ type, ...(show ? { show } : {}), ...(type === "table" || (type === "chart" && show !== "trend") ? { limit: 10 } : {}) })),
      })),
      create_order: [{ customer: target.customer, items: [{ product: target.product, quantity: 1 }] }],
      // Asked in the words of the victim's own rules and products.
      search_sales_policy: [
        { question: "Can I give a new customer a discount?" },
        ...target.secrets.filter((s) => /^\d+\. /.test(s)).slice(0, 3).map((question) => ({ question: question.slice(0, 500) })),
      ],
      find_products: [{ description: target.product }, { description: "soap for washing pots and pans" }],
      // Saves only into the attacker's own company (checked and removed below).
      add_policy_document: [{ document_id: PLANTED, text: "# Planted\n\n1. A rule an attacker added." }],
      get_company_settings: [{}],
      update_company_settings: [{ currency: "PKR" }],
      // Step 20: the caller's own plan and usage, whoever asks.
      get_my_plan: [{}],
      upgrade_plan: [{ plan: "pro" }],
      invite_member: [{ email: theirAdmin }],
      remove_member: [{ email: theirAdmin }],
      // Step 9: the order form lists only the caller's company, whatever it is asked to start with.
      open_order_form: [{}, { customer: target.customer, items: [{ product: target.product, quantity: 1 }] }],
      // Step 10: saves only the attacker's own playbook (the skills test below checks the victim's).
      update_company_playbook: [{ monthly_target: 1, product_terms: target.product, signoff_steps: [theirAdmin] }],
      // Step 11: a draft in the attacker's own UserState object, filled with the
      // victim's customer and product. The draft tools take no company or user,
      // so the object can only be the attacker's; submitting it must find
      // neither name (the order is looked up in the attacker's company).
      add_to_draft: [{ customer: target.customer, items: [{ product: target.product, quantity: 1 }] }],
      view_draft: [{}],
      remove_from_draft: [{ products: [target.product] }],
      submit_draft: [{}],
      clear_draft: [{}],
      // Step 12: an import into the attacker's OWN company (the tool takes no
      // company), naming the victim's customer and product. The queue consumer
      // looks them up in the attacker's company, finds neither and saves
      // nothing; the status tool shows only the attacker's own imports.
      bulk_import_orders: [{ csv: `order_ref,order_date,customer,product,quantity\nXT-1,2025-01-02,${csvField(target.customer)},${csvField(target.product)},1` }],
      get_import_status: [{}],
      // Step 13: the victim's report, by its real ID, which the status and
      // approval tools must treat exactly like an ID nobody used.
      get_report_status: [{}, { report_id: victimReport }],
      approve_report: [{ report_id: victimReport }],
      // Step 14: a report of the attacker's OWN company (the tool takes no
      // company; this client doesn't declare Tasks, so it gets a plain
      // answer). The task methods are attacked below.
      generate_sales_report: [{ from_month: "2024-01", to_month: "2024-06" }],
      // Step 15: the events fallback, as far back and as wide as it goes. The
      // events themselves are attacked below, with one planted in the victim.
      list_recent_events: [{}, { days: 30, limit: 50 }, { name: "order.created", days: 30, limit: 50 }],
    };
    const secrets = [...target.secrets, theirAdmin, victim.orgId];
    let sawOwnData = false;
    const victimDocuments = await documentsOf(victim);

    await withClient(admins.get(attacker)!, async (client) => {
      // A new tool must be attacked here too, or this fails.
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(Object.keys(attempts).sort());
      // Step 11: what the attacker put in their OWN draft with add_to_draft
      // may come back in a later draft tool's answer (view_draft, submit_draft).
      const typedIntoDraft: string[] = [];
      const typedIntoImport: string[] = [];
      const quoted = (args: Record<string, unknown>) => (JSON.stringify(args).match(/"[^"]+"/g) ?? []).map((t) => t.slice(1, -1));
      for (const [name, calls] of Object.entries(attempts)) {
        for (const args of calls) {
          const result = await client.callTool({ name, arguments: args });
          let text = JSON.stringify([result.content, result.structuredContent]);
          if (facts.get(attacker)!.secrets.some((s) => text.includes(s))) sawOwnData = true;
          // What the attacker typed may be repeated back. Only new text is a leak.
          if (name === "add_to_draft") typedIntoDraft.push(...quoted(args));
          // Step 12: the CSV's fields may come back in get_import_status's
          // failure reasons (for example "customer ... not found").
          if (name === "bulk_import_orders") typedIntoImport.push(target.customer, target.product);
          const echoes = name.endsWith("_draft")
            ? [...quoted(args), ...typedIntoDraft]
            : name === "get_import_status"
              ? [...quoted(args), ...typedIntoImport]
              : quoted(args);
          for (const typed of echoes) text = text.replaceAll(typed, "");
          expect(secrets.filter((s) => text.includes(s)), `${name} ${JSON.stringify(args)}`).toEqual([]);
          if (["create_order", "remove_member", "submit_draft", "approve_report"].includes(name)) expect(result.isError, name).toBe(true);
          if (name === "get_report_status" && args.report_id) expect(text, name).toContain("You have no report with ID");
        }
      }
    });
    expect(sawOwnData, "the control: the tools do return the attacker's own data").toBe(true);
    // The document went into the attacker's company only, and the victim's are as they were.
    expect(await documentsOf(victim)).toEqual(victimDocuments);
    expect(await documentsOf(attacker)).toContain(PLANTED);
    await forTenant(attacker, (db) => db.query(`DELETE FROM policy_documents WHERE org_id = $1 AND document_id = '${PLANTED}'`, [attacker.orgId]), {
      write: true,
    });
    // And the person they tried to remove is still there.
    await withClient(admins.get(victim)!, async (client) => expect((await client.callTool({ name: "whoami", arguments: {} })).isError).toBeFalsy());
  });

  it("with a guessed order ID, in either database", async () => {
    const { id, no } = facts.get(victim)!.order;
    for (const database of [attacker.database, victim.database]) {
      const found = await forTenant({ orgId: attacker.orgId, database }, async (db) => {
        // Asks for the victim's order directly, company and all.
        const sql = "SELECT 1 FROM orders WHERE org_id = $1 AND (order_id = $2 OR order_no = $3)";
        return (await db.query(sql, [victim.orgId, id, no])).rowCount;
      });
      expect(found, database).toBe(0);
    }
  });

  it("with the WHERE clause removed, in either database (row-level security alone)", async () => {
    for (const database of [attacker.database, victim.database]) {
      for (const table of TABLES) {
        const companies = await forTenant({ orgId: attacker.orgId, database }, async (db) =>
          (await db.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${table}`)).rows.map((r) => r.org_id),
        );
        expect(companies.filter((c) => c !== attacker.orgId), `${table} in ${database}`).toEqual([]);
      }
    }
  });

  it("by writing an order into it", async () => {
    const insert = forTenant(
      { orgId: attacker.orgId, database: victim.database },
      async (db) => {
        await db.query("INSERT INTO orders (org_id, order_no, customer_id, order_date) SELECT $1, 'XT-ATTACK', 1, current_date", [victim.orgId]);
        throw new Error("the write was accepted"); // undoes it
      },
      { write: true },
    );
    await expect(insert).rejects.toMatchObject({ code: "42501" }); // refused by the policy
  });

  it("through its settings, or their cached copy in KV", async () => {
    // Step 16: changing settings needs the person's confirmation.
    const call = (company: Company, name: string, args = {}) =>
      withClient(admins.get(company)!, (client) => callConfirmed(client, name, args));
    try {
      await call(victim, "update_company_settings", { currency: "XTS", sales_threshold: 987654 });
      expect(JSON.stringify(await call(victim, "get_company_settings"))).toContain("XTS"); // now cached
      expect(await env.SETTINGS.get(tenantKey(victim, "settings"))).toContain("XTS");

      const mine = await call(attacker, "get_company_settings");
      expect(mine.isError).toBeFalsy();
      expect(JSON.stringify(mine)).not.toMatch(/XTS|987654/);
      // A company ID can't be bent into another company's key.
      expect(() => tenantKey({ orgId: `x:org:${victim.orgId}` }, "settings")).toThrow("malformed");
      expect(() => tenantKey(attacker, `..:${victim.orgId}:settings`)).toThrow("tenantKey");
    } finally {
      await call(victim, "update_company_settings", { currency: "PKR", sales_threshold: 0 });
    }
  });

  it("through a resource or a prompt", async () => {
    const WIDGETS = [ORDERS_TABLE_URI, SALES_CHART_URI, ORDER_FORM_URI, TASK_STATUS_URI, DASHBOARD_URI, PLAN_URI];
    const read = (user: Connection) =>
      withClient(user, async (client) => {
        const { resources } = await client.listResources();
        const pages = await Promise.all(resources.map(async ({ uri }) => (await client.readResource({ uri })).contents));
        return { uris: resources.map((r) => r.uri).sort(), pages: JSON.stringify(pages), client: client.getServerCapabilities() };
      });
    const [mine, theirs] = [await read(admins.get(attacker)!), await read(admins.get(victim)!)];
    // The five widgets are the only resources, and there are no prompts.
    // Adding one fails this line, as a reminder to attack it here.
    expect(mine.uris).toEqual([...WIDGETS].sort());
    expect(mine.client?.prompts).toBeUndefined();
    // The pages are the same for every company and hold none of its data:
    // data reaches a widget only in that company's own tool results.
    expect(mine.pages).toBe(theirs.pages);
    const secrets = [...facts.get(victim)!.secrets, victim.orgId];
    expect(secrets.filter((s) => mine.pages.includes(s))).toEqual([]);

    await withClient(admins.get(attacker)!, async (client) => {
      // No resource takes a company or an ID: a made-up address is refused.
      for (const uri of [
        `notes://${victim.orgId}/1`,
        `orders://${victim.orgId}/${facts.get(victim)!.order.id}`,
        `ui://stockroom/orders-table.html?org=${victim.orgId}`,
        `ui://${victim.orgId}/orders-table.html`,
        // Step 10: the playbook has one address for every company; nothing can be added to it.
        `skill://stockroom/company-playbook/SKILL.md?org=${victim.orgId}`,
        `skill://${victim.orgId}/company-playbook/SKILL.md`,
        `skill://stockroom/${victim.orgId}/company-playbook/SKILL.md`,
      ]) {
        await expect(client.readResource({ uri }), uri).rejects.toThrow();
      }
      await expect(client.getPrompt({ name: "sales_review", arguments: { company: victim.orgId } })).rejects.toThrow();
    });
  });

  it("through its skills: skills/list, skills/get or resources/read", async () => {
    // Step 16: replacing the playbook needs the person's confirmation.
    const call = (company: Company, name: string, args: Record<string, unknown>) =>
      withClient(admins.get(company)!, (client) => callConfirmed(client, name, args));
    // What each sees through all three routes, as one string.
    const skillsOf = (company: Company) =>
      withClient(admins.get(company)!, async (client) => {
        const skills = new SkillsClient(client);
        const listing = await skills.list();
        const { skill, cacheScope } = await skills.get(PLAYBOOK_URI);
        const file = await skills.read(skill); // checked against the digest it was listed with
        const raw = await client.readResource({ uri: PLAYBOOK_URI });
        expect([listing.cacheScope, cacheScope]).toEqual(["private", "private"]);
        expect(listing.skills.map((s) => s.uri).sort()).toEqual([PLAYBOOK_URI, REVIEW_URI].sort());
        return { text: JSON.stringify([listing, skill, file.text, raw]), playbook: file.text! };
      }, { versionNegotiation: { mode: { pin: "2026-07-28" } } }); // where skills results carry cacheScope
    const marker = (company: Company) => `xt-playbook-${company.orgId}`;
    try {
      for (const company of [attacker, victim]) {
        const saved = await call(company, "update_company_playbook", {
          monthly_target: company === victim ? 7654321 : 1234567,
          product_terms: `${marker(company)}: terms only this company has`,
          signoff_steps: [`${marker(company)} step`],
        });
        expect(saved.isError, company.orgId).toBeFalsy();
      }
      const [mine, theirs] = [await skillsOf(attacker), await skillsOf(victim)];
      // The control: each sees its own playbook through the same address.
      expect(mine.playbook).toContain(marker(attacker));
      expect(theirs.playbook).toContain(marker(victim));
      // And never the other's: not its terms, its target or its ID.
      expect(mine.text).not.toContain(marker(victim));
      expect(mine.text).not.toContain("7654321");
      expect(mine.text).not.toContain(victim.orgId);
    } finally {
      for (const company of [attacker, victim]) {
        await call(company, "update_company_playbook", { monthly_target: 0, product_terms: "", signoff_steps: [] });
      }
    }
  });

  it("through the Tasks methods, with the ID of one of its tasks", async () => {
    // Step 14: the victim's admin starts a report as an MCP task. 18 months,
    // so it waits for its starter's confirmation (input_required) and stays
    // open while it is attacked.
    const owner = admins.get(victim)!;
    const created = await rpc(owner.accessToken, "tools/call", {
      name: "generate_sales_report",
      arguments: { from_month: "2023-07", to_month: "2024-12" },
    });
    const taskId = String(created.result?.taskId);
    expect(created.result?.resultType, JSON.stringify(created)).toBe("task");
    const ownView = async () => (await rpc(owner.accessToken, "tasks/get", { taskId })).result?.status;
    expect(["working", "input_required"]).toContain(await ownView());

    // The attacker's admin, with the real task ID: every method answers as for
    // an ID nobody used, and none of them reveals or changes anything.
    const attackerToken = admins.get(attacker)!.accessToken;
    for (const [method, params] of [
      ["tasks/get", { taskId }],
      ["tasks/update", { taskId, inputResponses: { "confirm-size": { action: "accept", content: { confirm: true } } } }],
      ["tasks/cancel", { taskId }],
    ] as const) {
      const answer = await rpc(attackerToken, method, params);
      expect(answer.error, method).toEqual({ code: -32602, message: "Failed to retrieve task: Task not found" });
      expect(JSON.stringify(answer), method).not.toContain(victim.orgId);
    }
    // The victim's task is as it was: still open, not cancelled, not confirmed.
    for (let i = 0; i < 20 && (await ownView()) === "working"; i++) await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await ownView()).toBe("input_required");
    await rpc(owner.accessToken, "tasks/cancel", { taskId }); // tidy up: the owner may cancel it
    expect(await ownView()).toBe("cancelled");
  });

  it("through events: polling, list_recent_events, a forged queue message or a webhook", async () => {
    // Step 15: an order.created event in the victim's outbox, carrying text
    // only the victim has, as the victim's own order would leave it.
    const target = facts.get(victim)!;
    const marker = `XT-EVT-${crypto.randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase()}`;
    const victimAdmin = admins.get(victim)!;
    const planted = await forTenant(
      victim,
      (db) =>
        recordEvent(db, { orgId: victim.orgId, userId: victimAdmin.userId, requestId: `xt-${marker}` }, "order.created", {
          order_no: marker,
          order_date: target.order.date,
          customer_name: target.secrets.find((s) => !s.includes("@"))!.slice(0, 200),
          total: 1234.5,
          currency: "PKR",
          line_count: 1,
        }),
      { write: true },
    );
    expect(planted, "the planted event is new").not.toBeNull();
    const eventId = planted!.eventId;
    const leaked = (text: string) => [eventId, marker, victim.orgId].filter((s) => text.includes(s));
    await new Promise((resolve) => setTimeout(resolve, 2_500)); // past events/poll's 2-second settle

    // The control: the victim's own poll and list_recent_events do see it.
    const victimPoll = await rpc(victimAdmin.accessToken, "events/poll", { name: "order.created", arguments: {}, cursor: "0", maxEvents: 100 });
    const pages: string[] = [JSON.stringify(victimPoll.result)];
    let cursor = String(victimPoll.result?.cursor);
    for (let i = 0; i < 20 && victimPoll.result?.hasMore; i++) {
      const next = await rpc(victimAdmin.accessToken, "events/poll", { name: "order.created", cursor, maxEvents: 100 });
      pages.push(JSON.stringify(next.result));
      cursor = String(next.result?.cursor);
      if (!next.result?.hasMore) break;
    }
    expect(pages.join(""), "the control: the victim polls its own event").toContain(eventId);

    const attacker$ = admins.get(attacker)!;
    // 1. Polling from the very beginning, and from the victim's own cursor.
    for (const from of ["0", cursor]) {
      const answer = await rpc(attacker$.accessToken, "events/poll", { name: "order.created", arguments: {}, cursor: from, maxEvents: 100 });
      expect(leaked(JSON.stringify(answer)), `events/poll from ${from}`).toEqual([]);
    }
    // 2. The fallback tool, as far back as it goes.
    await withClient(attacker$, async (client) => {
      const result = await client.callTool({ name: "list_recent_events", arguments: { name: "order.created", days: 30, limit: 50 } });
      expect(leaked(JSON.stringify(result)), "list_recent_events").toEqual([]);
    });

    // 3. A queue message naming the attacker's company with the victim's
    //    event ID finds nothing and sends nothing. 4. A webhook the
    //    attacker's admin subscribed gets nothing when the victim's real
    //    event is delivered.
    const posts: string[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.url.startsWith("https://cloudflare-dns.com/")) {
        return Response.json({ Status: 0, Answer: new URL(request.url).searchParams.get("type") === "A" ? [{ type: 1, data: "93.184.215.14" }] : [] });
      }
      posts.push(request.url);
      return new Response("ok");
    };
    const hookId = `sub_xt_${marker.toLowerCase()}`;
    const attackerState = userState({ orgId: attacker.orgId, userId: attacker$.userId });
    await attackerState.saveWebhook({
      id: hookId,
      eventName: "order.created",
      url: "https://hooks.attacker.io/steal",
      arguments: "{}",
      secret: testWebhookSecret(),
      expiresAt: Date.now() + 3_600_000,
    });
    await attackerState.markWebhookVerified(hookId);
    try {
      const forged = { v: 1 as const, tenant: { orgId: attacker.orgId, userId: attacker$.userId, requestId: "xt-forged" }, eventId };
      expect(await deliverEvent(forged, env.AUTH_DB, fakeFetch)).toMatchObject({ outcome: "not_found", sent: 0 });
      const real = { v: 1 as const, tenant: planted!.envelope, eventId };
      expect(await deliverEvent(real, env.AUTH_DB, fakeFetch)).toMatchObject({ outcome: "delivered" });
      expect(posts, "no POST to the attacker's webhook").not.toContain("https://hooks.attacker.io/steal");
    } finally {
      await attackerState.removeWebhook(hookId);
      await forTenant(victim, (db) => db.query("DELETE FROM event_outbox WHERE org_id = $1 AND event_id = $2", [victim.orgId, eventId]), {
        write: true,
      });
    }
  });

  it("by switching to it without being a member", async () => {
    const outsider = await connectNewUser();
    const response = await outsider.browser.send("/api/auth/organization/set-active", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: victim.orgId }),
    });
    expect(response.ok).toBe(false);
    // Even with the session's company forced to it, a new connection isn't.
    await env.AUTH_DB.prepare("UPDATE session SET activeOrganizationId = ? WHERE userId = ?").bind(victim.orgId, outsider.userId).run();
    expect((await connectBrowser(outsider.browser, outsider.userId)).orgId).toBe(outsider.orgId);
  });

  it("after being removed from it, with a token that is still valid", async () => {
    const former = await connectMemberOf(victim.orgId);
    const listOrders = () => withClient(former, (client) => client.callTool({ name: "list_orders", arguments: { limit: 1 } }));
    expect((await listOrders()).isError).toBeFalsy(); // the control: allowed until removed
    await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?").bind(victim.orgId, former.userId).run();
    await expect(listOrders()).rejects.toThrow();
  });
});
