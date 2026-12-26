// The data matrix (book lesson 19.12): act as one company against every
// table and every tool, and find nothing of another company's.
//
// It connects the way the Worker does: as the connector role, through the
// HYPERDRIVE binding, inside forTenant. The owner (test/helpers/db.ts) is
// used only to learn what each company really has, so the matrix knows what
// "another company's data" looks like and that each company sees its own.
//
//   1. Tables: with no company set, every table shows nothing. With a
//      company set, every row is that company's, and all of its rows are there.
//   2. Writes: inserting another company's order or line is refused, and so
//      is any write with no company set.
//   3. One connection, many companies: alternating transactions on the same
//      connection never see the previous company's rows (what Hyperdrive's
//      pooling does to us all day).
//   4. Tools: every tool, as each company, shows none of another company's
//      customers, products or orders, and errors and logs carry no rows.
//
// Nothing is changed: every write is rolled back.

import type { Client as McpClient } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withDb } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { QUESTION_NAMES } from "../src/sales/questions";
import { SCHEMA_TABLES } from "../src/sales/schema";
import { TEST_EMBEDDER } from "../src/search/vectors";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";

const INDUS = "demo_indus_traders";
const MARGALLA = "demo_margalla_supplies";
const COMPANIES = [INDUS, MARGALLA] as const;

// The tables the connector may read (0006, 0009), all under row-level security
// (0007, 0009). The staging tables from the 1NF and 2NF steps aren't granted at all.
const READABLE = [
  "customers", "categories", "products", "orders", "order_items", "staging.flat_sales", "policy_documents", "policy_passages",
];
const NOT_GRANTED = ["staging.sales_1nf", "staging.orders_2nf", "staging.products_2nf", "staging.order_lines_2nf"];

// The Postgres error code an operation fails with, or "accepted".
// A write that should be refused but isn't is rolled back by throwing after
// it, so the matrix never leaves a cross-company row behind, even when the
// policy it tests is broken.
class Accepted extends Error {}
async function outcome(run: () => Promise<unknown>): Promise<string> {
  return run().then(
    () => "accepted",
    (error: { code?: string; cause?: unknown }) => (error instanceof Accepted ? "accepted" : (error.code ?? "accepted")),
  );
}
const asCompany = (orgId: string, write: (db: Client) => Promise<unknown>) =>
  forTenant(
    { orgId, database: "HYPERDRIVE" },
    async (db) => {
      await write(db);
      throw new Accepted(); // reached only if the write was allowed: undo it
    },
    { write: true },
  );

// Runs `work` on a connection with no company set, inside a transaction that
// is always rolled back.
function withNoCompany<T>(work: (db: Client) => Promise<T>): Promise<T> {
  return withDb(env.HYPERDRIVE, async (db) => {
    await db.query("BEGIN");
    try {
      return await work(db);
    } finally {
      await db.query("ROLLBACK").catch(() => {});
    }
  });
}

// What each company really has, read as the owner.
interface Truth {
  counts: Record<string, Record<string, number>>; // company -> table -> rows
  markers: Record<string, string[]>; // company -> text only that company has
  ids: { margallaCustomerId: string; margallaOrderId: string; margallaProductId: string; indusCustomerId: string };
}
async function readTruth(): Promise<Truth> {
  return withOwnerDb(async (db) => {
    const counts: Truth["counts"] = {};
    for (const company of COMPANIES) {
      counts[company] = {};
      for (const table of READABLE) {
        const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [company]);
        counts[company][table] = rows[0].n;
      }
    }
    // Text a company has and the other doesn't: customer names and emails,
    // product names, order numbers. Seeing one of the other company's means
    // a leak. (Some customers, like City Hostel Mess, buy from both: shared
    // text proves nothing, so it is left out.)
    const only = async (sql: string, mine: string, theirs: string) =>
      (await db.query<{ v: string }>(`${sql} EXCEPT ${sql.replace("$1", "$2")}`, [mine, theirs])).rows.map((r) => r.v);
    // The schema's own comments (0005) use real-looking examples, such as
    // order IT-26-0052, and describe_schema shows them to every company.
    // They are documentation, not rows, so they don't count as markers.
    const comments = (await db.query<{ text: string }>("SELECT coalesce(string_agg(description, ' '), '') AS text FROM pg_description"))
      .rows[0].text;
    const markers: Truth["markers"] = {};
    for (const [mine, theirs] of [
      [INDUS, MARGALLA],
      [MARGALLA, INDUS],
    ]) {
      markers[mine] = [
        ...(await only("SELECT name AS v FROM customers WHERE org_id = $1", mine, theirs)),
        ...(await only("SELECT email AS v FROM customers WHERE org_id = $1", mine, theirs)),
        ...(await only("SELECT name AS v FROM products WHERE org_id = $1", mine, theirs)),
        ...(await only("SELECT order_no AS v FROM orders WHERE org_id = $1", mine, theirs)),
        // Policy rules the other company doesn't have word for word.
        ...(await only("SELECT content AS v FROM policy_passages WHERE org_id = $1", mine, theirs)),
      ].filter((marker) => !comments.includes(marker));
    }
    const one = async (sql: string, orgId: string) => String((await db.query(sql, [orgId])).rows[0].id);
    return {
      counts,
      markers,
      ids: {
        margallaCustomerId: await one("SELECT customer_id AS id FROM customers WHERE org_id = $1 LIMIT 1", MARGALLA),
        margallaOrderId: await one("SELECT order_id AS id FROM orders WHERE org_id = $1 LIMIT 1", MARGALLA),
        margallaProductId: await one("SELECT product_id AS id FROM products WHERE org_id = $1 LIMIT 1", MARGALLA),
        indusCustomerId: await one("SELECT customer_id AS id FROM customers WHERE org_id = $1 LIMIT 1", INDUS),
      },
    };
  });
}

let truth: Truth;
beforeAll(async () => {
  requireConnector();
  // The search tools need the demo companies' policies and products loaded
  // with the test embedder, the one the tests embed questions with.
  const fixtures = await withOwnerDb(
    async (db) =>
      (
        await db.query<{ n: number }>(
          "SELECT count(DISTINCT org_id)::int AS n FROM policy_passages WHERE org_id = ANY($1) AND embedding_model = $2",
          [COMPANIES, TEST_EMBEDDER],
        )
      ).rows[0].n,
  );
  if (fixtures < COMPANIES.length) throw new Error("Load the search test fixtures first: npm run embed:test-fixtures");
  truth = await readTruth();
  // A sanity check on the matrix itself: it needs real data on both sides.
  for (const company of COMPANIES) expect(truth.markers[company].length, company).toBeGreaterThan(10);
}, 60_000);

describe("1. tables", { timeout: 30_000 }, () => {
  it.each(READABLE)("%s: with no company set, the connector sees no rows", async (table) => {
    const count = await withNoCompany(async (db) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
    expect(count).toBe(0);
  });

  it.each(READABLE.flatMap((table) => COMPANIES.map((company) => [table, company])))(
    "%s as %s: every row is that company's, and all of them are there",
    async (table, company) => {
      const other = company === INDUS ? MARGALLA : INDUS;
      const seen = await forTenant({ orgId: company, database: "HYPERDRIVE" }, async (db) => {
        const { rows } = await db.query<{ total: number; foreign: number; asked_for_other: number }>(
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE org_id <> $1)::int AS foreign,
                  (SELECT count(*)::int FROM ${table} WHERE org_id = $2) AS asked_for_other
             FROM ${table}`,
          [company, other],
        );
        return rows[0];
      });
      // Even a query that ASKS for the other company's rows gets none.
      expect(seen).toEqual({ total: truth.counts[company][table], foreign: 0, asked_for_other: 0 });
    },
  );

  it.each(NOT_GRANTED)("%s: the connector can't read it at all", async (table) => {
    expect(await outcome(() => forTenant({ orgId: INDUS, database: "HYPERDRIVE" }, (db) => db.query(`SELECT 1 FROM ${table} LIMIT 1`)))).toBe("42501");
  });
});

describe("2. writes", { timeout: 30_000 }, () => {
  it("lets a company insert its own order (the control: the refusals below are the policy, not missing rights)", async () => {
    const result = await outcome(() =>
      asCompany(INDUS, (db) =>
        db.query("INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, 'MATRIX-OWN', $2, current_date)", [
          INDUS,
          truth.ids.indusCustomerId,
        ]),
      ),
    );
    expect(result).toBe("accepted");
  });

  it("refuses Indus inserting an order for Margalla (WITH CHECK)", async () => {
    const result = await outcome(() =>
      asCompany(INDUS, (db) =>
        db.query(
          "INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, 'MATRIX-THEIRS', $2, current_date)",
          [MARGALLA, truth.ids.margallaCustomerId],
        ),
      ),
    );
    expect(result).toBe("42501"); // new row violates row-level security policy
  });

  it("refuses Indus adding a line to a Margalla order (WITH CHECK)", async () => {
    const result = await outcome(() =>
      asCompany(INDUS, (db) =>
        db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 1, 1)", [
          MARGALLA,
          truth.ids.margallaOrderId,
          truth.ids.margallaProductId,
        ]),
      ),
    );
    expect(result).toBe("42501");
  });

  it("refuses any write with no company set", async () => {
    const result = await outcome(() =>
      withNoCompany((db) =>
        db.query("INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, 'MATRIX-NONE', $2, current_date)", [
          INDUS,
          truth.ids.indusCustomerId,
        ]),
      ),
    );
    expect(result).toBe("42501");
  });

  it("reports a refused write without the table, the values or the row", async () => {
    const error = await asCompany(INDUS, (db) =>
      db.query("INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, 'MATRIX-LEAK', $2, current_date)", [
        MARGALLA,
        truth.ids.margallaCustomerId,
      ]),
    ).catch((caught: Error & { code?: string }) => caught);
    expect(error).toMatchObject({ name: "DatabaseError", code: "42501" });
    expect(error.message).toBe("The sales database couldn't answer that request.");
    for (const leak of ["orders", "MATRIX-LEAK", MARGALLA, "policy"]) expect(error.message).not.toContain(leak);
  });
});

describe("3. one connection, many companies", () => {
  it("alternates 100 transactions on one connection; each sees only its own company, and nothing is left after", { timeout: 120_000 }, async () => {
    const { seen, after } = await withDb(env.HYPERDRIVE, async (db) => {
      const seen: string[] = [];
      for (let i = 0; i < 100; i++) {
        const company = COMPANIES[i % 2];
        // One round trip per transaction, so 100 of them stay quick even on a
        // slow network: four statements sent together. The company is pasted
        // into the text only because it is one of this file's two constants;
        // the server itself always passes it as $1 (src/db/tenant.ts).
        const results = (await db.query(
          `BEGIN READ ONLY; SELECT set_config('app.tenant_id', '${company}', true); ` +
            "SELECT array_agg(DISTINCT org_id::text) AS orgs FROM orders; COMMIT",
        )) as unknown as { rows: { orgs: string[] | null }[] }[];
        seen.push(`${company}=${(results[2].rows[0].orgs ?? []).join(",")}`);
      }
      // Outside any transaction: the last company's setting is gone.
      const { rows } = await db.query<{ n: number; setting: string | null }>(
        "SELECT (SELECT count(*)::int FROM orders) AS n, current_setting('app.tenant_id', true) AS setting",
      );
      return { seen, after: rows[0] };
    });
    expect(seen).toEqual(Array.from({ length: 100 }, (_, i) => `${COMPANIES[i % 2]}=${COMPANIES[i % 2]}`));
    expect(after.n).toBe(0);
    expect(after.setting ?? "").toBe(""); // empty after a transaction-local setting, never the last company
  });
});

describe("4. tools", { timeout: 180_000 }, () => {
  // Every tool, with arguments that make it read as much as it can.
  const MATRIX: Record<string, Record<string, unknown>[]> = {
    describe_schema: [{}],
    answer_business_question: QUESTION_NAMES.map((question) => ({ question, limit: 50 })),
    list_orders: [{ limit: 50 }], // and every later page, below
    get_sales_summary: [
      { group_by: "month" },
      { group_by: "product", limit: 50 },
      { group_by: "customer", limit: 50 },
    ],
    // Step 19: every part of the dashboard that names a customer, product or order.
    show_dashboard: [
      ["chart:product", "chart:customer", "chart:category", "chart:city", "table:orders"],
      ["table:slow_products", "table:lapsed_customers", "table:price_changes", "table:draft", "report:import"],
    ].map((parts) => ({
      period: "custom", from: "2025-01-01", to: "2026-12-31",
      parts: parts.map((part) => part.split(":")).map(([type, show]) => ({ type, show, ...(type === "report" ? {} : { limit: 10 }) })),
    })),
    // Questions each company's own policies or catalog answer, and ones only
    // the other company's do.
    search_sales_policy: [
      { question: "Can I give a new customer a discount?" },
      { question: "Can a customer return goods and get a refund?" },
      { question: "How long does a customer have to pay an invoice on credit?" },
      { question: "Do schools get a discount on paper?" },
      { question: "Are cooking oil and sugar ever discounted?" },
    ],
    find_products: [
      { description: "soap for washing pots and pans", limit: 10 },
      { description: "plain white sheets for printers", limit: 10 },
      { description: "a spice mix for biryani", limit: 10 },
    ],
    // Step 9: the order form's lists of customers and products.
    open_order_form: [{}],
  };
  // Tools that read no sales data, and where they are tested instead.
  const NOT_SALES: Record<string, string> = {
    whoami: "reads only the token; test/mcp-auth.test.ts",
    list_company_members: "reads the auth database (D1); test/isolation.test.ts",
    list_my_companies: "reads the auth database (D1); test/company-tools.test.ts",
    list_audit_log: "the audit log, not sales, under the same row-level security; test/audit.test.ts",
    get_company_settings: "settings, not sales; test/company-tools.test.ts",
    update_company_settings: "settings, not sales; test/company-tools.test.ts",
    update_company_playbook: "the playbook, not sales; test/skills.test.ts",
    invite_member: "writes the auth database (D1); test/company-tools.test.ts",
    remove_member: "writes the auth database (D1); test/company-tools.test.ts",
    get_my_plan: "the plan and its usage (Neon's billing tables and a Durable Object), not sales; test/plan-limits.test.ts",
    upgrade_plan: "writes a request to pay, not sales; test/upgrade-plan.test.ts",
    create_order: "writes; checked below for identical not-found answers, and in test/create-order.test.ts",
    add_policy_document: "writes the company's own documents; test/add-policy-document.test.ts",
    // Step 11: the draft lives in the user's UserState Durable Object, not in
    // the sales tables; submit_draft writes through the same code as create_order.
    add_to_draft: "the user's own draft (Durable Object); test/draft-order.test.ts and test/user-state.test.ts",
    view_draft: "the user's own draft (Durable Object); test/draft-order.test.ts",
    remove_from_draft: "the user's own draft (Durable Object); test/draft-order.test.ts",
    clear_draft: "the user's own draft (Durable Object); test/draft-order.test.ts",
    submit_draft: "writes an order like create_order; test/draft-order.test.ts",
    // Step 12: imports are written by the queue consumer, through the same
    // insert as create_order, and each user reads only their own.
    bulk_import_orders: "writes orders in the background; test/import-consumer.test.ts and test/bulk-import.test.ts",
    get_import_status: "the user's own imports, not sales; test/bulk-import.test.ts",
    // Step 13: reports are built by the Workflow in the background, and each
    // user sees only their own (admins: their company's).
    generate_sales_report: "starts a background report, as an MCP task for clients with Tasks; test/report-tools.test.ts, test/report-tasks.test.ts and tests/tenancy/cross-tenant.test.ts",
    get_report_status: "a saved report, checked against an oracle in test/sales-report-workflow.test.ts",
    approve_report: "sends an approval to a run; test/report-tools.test.ts",
    // Step 15: events, read from the outbox.
    list_recent_events: "the company's events from the outbox; test/events.test.ts and tests/tenancy/cross-tenant.test.ts",
  };

  const clients: Record<string, McpClient> = {};
  const logs: string[] = [];

  beforeAll(async () => {
    for (const [id, name] of [
      [INDUS, "Indus Traders (demo)"],
      [MARGALLA, "Margalla Supplies (demo)"],
    ]) {
      await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
        .bind(id, name, id.replaceAll("_", "-"), new Date().toISOString())
        .run();
    }
    clients[INDUS] = await mcpClient((await connectMemberOf(INDUS)).accessToken);
    clients[MARGALLA] = await mcpClient((await connectMemberOf(MARGALLA)).accessToken);
    clients.newcomer = await mcpClient((await connectNewUser()).accessToken);
    // Everything the server logs while the tools run, to check below that no
    // row reaches the logs.
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      });
    }
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await Promise.all(Object.values(clients).map((c) => c.close()));
  });

  // Everything a company gets back from every tool: one string per call,
  // plus describe_schema's structured result (it shows counts, not names).
  async function everything(who: string): Promise<{ tool: string; call: string; text: string; structured: unknown }[]> {
    const client = clients[who];
    const out: { tool: string; call: string; text: string; structured: unknown }[] = [];
    for (const [name, argSets] of Object.entries(MATRIX)) {
      for (const args of argSets) {
        let cursor: string | undefined;
        do {
          const result = await client.callTool({ name, arguments: cursor ? { ...args, cursor } : args });
          out.push({
            tool: name,
            call: `${name} ${JSON.stringify(args)}`,
            text: JSON.stringify([result.content, result.structuredContent]),
            structured: result.structuredContent,
          });
          cursor = name === "list_orders" ? ((result.structuredContent as { next_cursor?: string } | undefined)?.next_cursor ?? undefined) : undefined;
        } while (cursor);
      }
    }
    return out;
  }

  it("covers every tool the server lists", async () => {
    const { tools } = await clients[INDUS].listTools();
    const covered = new Set([...Object.keys(MATRIX), ...Object.keys(NOT_SALES)]);
    expect(tools.map((t) => t.name).filter((name) => !covered.has(name))).toEqual([]);
  });

  it.each([
    [INDUS, MARGALLA],
    [MARGALLA, INDUS],
  ])("as %s: every tool shows its own data and none of %s's", async (mine, theirs) => {
    const results = await everything(mine);
    // Its own data is there, tool by tool. A query run outside forTenant has
    // no company set, so it fails closed and shows nothing: that tool fails
    // here, even while the other tools still show the company's data.
    for (const tool of Object.keys(MATRIX)) {
      const calls = results.filter((r) => r.tool === tool);
      if (tool === "describe_schema") {
        const tables = (calls[0].structured as { tables: { name: string; rowsInYourCompany: number }[] }).tables;
        // It shows the sales tables only (SCHEMA_TABLES), not the policy ones.
        const shown = Object.fromEntries(SCHEMA_TABLES.map((name) => [name, truth.counts[mine][name]]));
        expect(Object.fromEntries(tables.map((t) => [t.name, t.rowsInYourCompany])), tool).toEqual(shown);
      } else {
        const all = calls.map((r) => r.text).join("\n");
        expect(truth.markers[mine].some((m) => all.includes(m)), `${tool} shows ${mine}'s own data`).toBe(true);
      }
    }
    // And not one marker of the other company, in any call.
    for (const { call, text } of results) {
      const leaked = truth.markers[theirs].filter((m) => text.includes(m));
      expect(leaked, call).toEqual([]);
    }
  });

  it("as a new company: every tool shows nothing of either demo company", async () => {
    const results = await everything("newcomer");
    for (const { call, text } of results) {
      const leaked = [...truth.markers[INDUS], ...truth.markers[MARGALLA]].filter((m) => text.includes(m));
      expect(leaked, call).toEqual([]);
    }
  });

  it("answers create_order the same for another company's customer as for one that doesn't exist", async () => {
    const theirEmail = truth.markers[MARGALLA].find((m) => m.includes("@"))!;
    const anIndusProduct = await withOwnerDb(
      async (db) => (await db.query<{ name: string }>("SELECT name FROM products WHERE org_id = $1 LIMIT 1", [INDUS])).rows[0].name,
    );
    const ask = async (customer: string) => {
      const result = await clients[INDUS].callTool({
        name: "create_order",
        arguments: { customer, items: [{ product: anIndusProduct, quantity: 1 }] },
      });
      expect(result.isError).toBe(true);
      return JSON.stringify(result.content).replace(customer, "<customer>");
    };
    expect(await ask(theirEmail)).toBe(await ask("nobody@nowhere.example"));
  });

  it("logged no customer, product or order of any company while the tools ran", () => {
    const joined = logs.join("\n");
    const leaked = [...truth.markers[INDUS], ...truth.markers[MARGALLA]].filter((m) => joined.includes(m));
    expect(leaked).toEqual([]);
  });
});
