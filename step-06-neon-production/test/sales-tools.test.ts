// The three sales tools: describe_schema, answer_business_question and
// compare_designs.
//
// The first block checks the fixed SQL itself, without a database. The rest
// call the tools the way Claude or ChatGPT does (real OAuth sign-in, real MCP
// client) against your step-05-dev branch, which needs migrations 0001 to
// 0005 applied (npm run db:migrate). Nothing here writes to Neon.
//
// Company isolation: the test auth database gets two companies whose IDs are
// the demo companies' org_ids, so a member of each sees that company's sales,
// and a brand-new company sees none.

import type { Client } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMPARISON_NAMES, COMPARISONS, diffRows } from "../src/sales/comparisons";
import { QUESTION_NAMES, QUESTIONS } from "../src/sales/questions";
import { connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";

const INDUS = "demo_indus_traders";
const MARGALLA = "demo_margalla_supplies";

type Result = Awaited<ReturnType<Client["callTool"]>>;
type Row = Record<string, string | number | null>;

function textOf(result: Result): string {
  return (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");
}

describe("the fixed SQL", () => {
  it("has exactly ten questions", () => {
    expect(QUESTION_NAMES).toHaveLength(10);
  });

  it.each(QUESTION_NAMES)("%s starts from the company's own sales and uses only parameters", (name) => {
    const { sql } = QUESTIONS[name];
    // The shared CTE filters orders by the company ($1) and the date range.
    expect(sql).toContain("WHERE o.org_id = $1");
    expect(sql).toMatch(/\$2::date/);
    expect(sql).toMatch(/\$3::date/);
    expect(sql).toMatch(/LIMIT \$4/);
    // Every other table it reads is matched to the same company.
    for (const table of ["customers", "products", "categories"]) {
      const joins = sql.match(new RegExp(`(JOIN|FROM) ${table} AS (\\w+)`, "g")) ?? [];
      for (const join of joins) {
        const alias = join.split(" AS ")[1];
        expect(sql, `${name}: ${table} is matched to the company`).toMatch(
          new RegExp(`${alias}\\.org_id = (\\$1|\\w+\\.org_id)`),
        );
      }
    }
  });

  it.each(COMPARISON_NAMES)("%s filters both designs by the company", (name) => {
    expect(COMPARISONS[name].flatSql).toMatch(/WHERE org_id = \$1/);
    expect(COMPARISONS[name].normalizedSql).toMatch(/WHERE \w*\.?org_id = \$1/);
  });

  it("lines up two answers by key", () => {
    const { compared, counts, differences } = diffRows(
      [
        { key: "a", value: "Lahore" },
        { key: "b", value: "Islamabad | Rawalpindi" },
        { key: "c", value: null },
      ],
      [
        { key: "a", value: "Lahore" },
        { key: "b", value: "Islamabad" },
        { key: "d", value: 5 },
      ],
    );
    expect(compared).toBe(4);
    expect(counts).toEqual({ same: 1, different: 1, only_in_spreadsheet: 1, only_in_normalized: 1 });
    expect(differences.map((d) => [d.key, d.status])).toEqual([
      ["b", "different"],
      ["c", "only_in_spreadsheet"],
      ["d", "only_in_normalized"],
    ]);
  });
});

// Each call opens a fresh connection to Neon (no pool until step 6), so the
// live tests get more time than vitest's 5-second default.
describe("the sales tools, per company", { timeout: 20_000 }, () => {
  let indus: Client;
  let margalla: Client;
  let newcomer: Client; // a brand-new company with no sales data

  beforeAll(async () => {
    // Companies whose IDs match the demo data's org_ids. Written straight to
    // D1, because the HTTP route for creating companies is closed.
    for (const [id, name] of [
      [INDUS, "Indus Traders (demo)"],
      [MARGALLA, "Margalla Supplies (demo)"],
    ]) {
      await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
        .bind(id, name, id.replaceAll("_", "-"), new Date().toISOString())
        .run();
    }
    // Plain members, not admins: the sales tools are for everyone in the company.
    indus = await mcpClient((await connectMemberOf(INDUS)).accessToken);
    margalla = await mcpClient((await connectMemberOf(MARGALLA)).accessToken);
    newcomer = await mcpClient((await connectNewUser()).accessToken);
  }, 60_000);

  afterAll(async () => {
    await Promise.all([indus, margalla, newcomer].map((c) => c?.close()));
  });

  const ask = (client: Client, args: Record<string, unknown>) =>
    client.callTool({ name: "answer_business_question", arguments: args });

  describe("tools/list", () => {
    it("lists the three sales tools as read-only, refusing unknown arguments", async () => {
      const { tools } = await indus.listTools();
      for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
        const tool = tools.find((t) => t.name === name);
        expect(tool, name).toBeDefined();
        expect(tool!.annotations?.readOnlyHint, name).toBe(true);
        expect(tool!.annotations?.destructiveHint, name).toBe(false);
        expect(tool!.inputSchema.additionalProperties, name).toBe(false);
        // No input that could carry SQL or name a company.
        expect(Object.keys(tool!.inputSchema.properties ?? {}), name).not.toEqual(
          expect.arrayContaining([expect.stringMatching(/sql|query|org|company|user/i)]),
        );
      }
    });
  });

  describe("answer_business_question", () => {
    it("gives each company its own totals", async () => {
      const totals = async (client: Client) =>
        ((await ask(client, { question: "average_order_value" })).structuredContent as { rows: Row[] }).rows[0];
      expect(await totals(indus)).toMatchObject({ orders: 150, revenue: 2_202_180 });
      expect(await totals(margalla)).toMatchObject({ orders: 18, revenue: 396_600 });
    });

    it("never shows one company's customers to another", async () => {
      const customers = async (client: Client) =>
        ((await ask(client, { question: "top_customers", limit: 50 })).structuredContent as { rows: Row[] }).rows.map(
          (r) => r.customer,
        );
      const indusNames = await customers(indus);
      const margallaNames = await customers(margalla);
      expect(indusNames).toContain("Bismillah Kiryana Store");
      expect(margallaNames).not.toContain("Bismillah Kiryana Store");
      // City Hostel Mess buys from both companies; nobody else is shared.
      expect(margallaNames.filter((n) => indusNames.includes(n))).toEqual(["City Hostel Mess"]);
    });

    it("tells a company with no sales that it has none", async () => {
      const result = await ask(newcomer, { question: "monthly_revenue" });
      expect(result.isError).toBeFalsy();
      expect((result.structuredContent as { rows: Row[] }).rows).toEqual([]);
      expect(textOf(result)).toContain("no sales data yet");
    });

    it("answers all ten questions", { timeout: 60_000 }, async () => {
      for (const question of QUESTION_NAMES) {
        const result = await ask(indus, { question });
        expect(result.isError, `${question}: ${textOf(result)}`).toBeFalsy();
        expect((result.structuredContent as { rows: Row[] }).rows.length, question).toBeGreaterThan(0);
      }
    });

    it("limits to a date range and returns dates as text", async () => {
      const result = await ask(indus, { question: "monthly_revenue", from: "2026-07-01", to: "2026-09-30" });
      const { rows, period } = result.structuredContent as { rows: Row[]; period: unknown };
      expect(rows.map((r) => r.month)).toEqual(["2026-07", "2026-08", "2026-09"]);
      expect(period).toEqual({ from: "2026-07-01", to: "2026-09-30" });
    });

    it("honours the limit on ranked questions, and says when more rows exist", async () => {
      const result = await ask(indus, { question: "top_products", limit: 3 });
      const { rows, truncated } = result.structuredContent as { rows: Row[]; truncated: boolean };
      expect(rows.map((r) => r.product)).toEqual(["Canola Oil 5L", "Black Tea 950g", "Sunflower Oil 5L"]);
      expect(truncated).toBe(true);
    });

    it("shows the price paid on each order, not today's list price", async () => {
      const { rows } = (await ask(indus, { question: "price_changes", limit: 50 })).structuredContent as { rows: Row[] };
      expect(rows.find((r) => r.product === "Basmati Rice 5kg")).toMatchObject({
        first_price_paid: 2450,
        last_price_paid: 2650,
        list_price_today: 2650,
      });
    });

    it("refuses a backwards date range with a clear error", async () => {
      const result = await ask(indus, { question: "monthly_revenue", from: "2026-09-30", to: "2026-07-01" });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("backwards");
    });
  });

  describe("inputs the model can't use", () => {
    // Each must be refused before any query runs.
    it.each([
      ["an SQL string", "answer_business_question", { question: "monthly_revenue", sql: "SELECT * FROM customers" }],
      ["a company", "answer_business_question", { question: "monthly_revenue", orgId: MARGALLA }],
      ["a question that isn't on the list", "answer_business_question", { question: "all_customer_emails" }],
      ["an impossible date", "answer_business_question", { question: "monthly_revenue", from: "2026-02-30" }],
      ["a limit over the maximum", "answer_business_question", { question: "top_products", limit: 1000 }],
      ["a table outside the allow-list", "describe_schema", { table: "schema_migrations" }],
      ["a company", "describe_schema", { orgId: MARGALLA }],
      ["a comparison that isn't on the list", "compare_designs", { comparison: "everything" }],
    ])("refuses %s (%s)", async (_label, name, args) => {
      const result = await indus.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      // Refused by the input schema, so the tool's code (and its SQL) never ran.
      expect(textOf(result)).toContain("Input validation error");
    });
  });

  describe("describe_schema", () => {
    it("shows the tables, their keys and the caller's own row counts", async () => {
      const result = await indus.callTool({ name: "describe_schema", arguments: {} });
      expect(result.isError, textOf(result)).toBeFalsy();
      type Table = {
        name: string;
        description: string;
        rowsInYourCompany: number;
        primaryKey: string[];
        uniqueKeys: string[][];
        foreignKeys: { columns: string[]; referencesTable: string; referencesColumns: string[] }[];
        columns: { name: string; description: string }[];
      };
      const { tables } = result.structuredContent as { tables: Table[] };
      expect(tables.map((t) => t.name)).toEqual([
        "customers",
        "categories",
        "products",
        "orders",
        "order_items",
        "staging.flat_sales",
      ]);

      const orders = tables.find((t) => t.name === "orders")!;
      expect(orders.primaryKey).toEqual(["org_id", "order_id"]);
      expect(orders.rowsInYourCompany).toBe(150);
      expect(orders.foreignKeys).toEqual([
        expect.objectContaining({ columns: ["org_id", "customer_id"], referencesTable: "customers" }),
      ]);

      // The company is in every key of the normalized design (book lesson 19.7).
      for (const table of tables.filter((t) => !t.name.startsWith("staging."))) {
        expect(table.primaryKey[0], table.name).toBe("org_id");
        for (const unique of table.uniqueKeys) expect(unique[0], table.name).toBe("org_id");
        for (const fk of table.foreignKeys) {
          expect(fk.columns[0], table.name).toBe("org_id");
          expect(fk.referencesColumns[0], table.name).toBe("org_id");
        }
        expect(table.description, `${table.name} has a comment (migration 0005)`).not.toBe("");
      }

      const unitPrice = tables.find((t) => t.name === "order_items")!.columns.find((c) => c.name === "unit_price")!;
      expect(unitPrice.description).toContain("on purpose");
    });

    it("counts rows for the caller's company only", async () => {
      const count = async (client: Client) =>
        ((await client.callTool({ name: "describe_schema", arguments: { table: "orders" } })).structuredContent as {
          tables: { rowsInYourCompany: number }[];
        }).tables[0].rowsInYourCompany;
      expect(await count(margalla)).toBe(18);
      expect(await count(newcomer)).toBe(0);
    });
  });

  describe("compare_designs", () => {
    it("finds the customer the spreadsheet gave two cities", async () => {
      const result = await indus.callTool({ name: "compare_designs", arguments: { comparison: "customer_cities" } });
      expect(result.isError, textOf(result)).toBeFalsy();
      const { differences, anomalies, spreadsheetSql } = result.structuredContent as {
        differences: { key: string; spreadsheet: string; normalized: string; status: string }[];
        anomalies: { kind: string }[];
        spreadsheetSql: string;
      };
      expect(differences).toEqual([
        {
          key: "bismillah.kiryana@mail.example",
          spreadsheet: "Islamabad | Rawalpindi",
          normalized: "Islamabad",
          status: "different",
        },
      ]);
      expect(anomalies.map((a) => a.kind)).toEqual(["update anomaly"]);
      expect(spreadsheetSql).toContain("staging.flat_sales");
    });

    it("shows the multi-product cells the spreadsheet can't count", async () => {
      const result = await indus.callTool({ name: "compare_designs", arguments: { comparison: "units_by_product" } });
      const { summary } = result.structuredContent as { summary: Record<string, number> };
      expect(summary).toMatchObject({ onlyInSpreadsheet: 6, onlyInNormalized: 0 });
      expect(summary.different).toBeGreaterThan(0);
    });

    it("finds no difference in monthly revenue: normalizing lost nothing", async () => {
      const result = await indus.callTool({ name: "compare_designs", arguments: { comparison: "monthly_revenue" } });
      const { summary, differences } = result.structuredContent as {
        summary: Record<string, number>;
        differences: unknown[];
      };
      expect(summary).toMatchObject({ compared: 12, same: 12 });
      expect(differences).toEqual([]);
    });

    it("compares only the caller's company", async () => {
      // Bismillah is Indus Traders' customer: Margalla's comparison never sees it.
      const result = await margalla.callTool({ name: "compare_designs", arguments: { comparison: "customer_cities" } });
      const { summary, differences } = result.structuredContent as { summary: Record<string, number>; differences: unknown[] };
      expect(summary.compared).toBe(4);
      expect(differences).toEqual([]);
      expect(textOf(result)).not.toContain("bismillah");

      const empty = await newcomer.callTool({ name: "compare_designs", arguments: { comparison: "customer_cities" } });
      expect((empty.structuredContent as { summary: Record<string, number> }).summary.compared).toBe(0);
      expect(textOf(empty)).toContain("no sales data yet");
    });
  });
});
