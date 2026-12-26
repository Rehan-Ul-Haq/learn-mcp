/// <reference types="vite/client" />
// The query check (book lesson 19.12): reads the server's source code and
// fails if any query could run without the company.
//
// Row-level security already hides other companies' rows, so a query that
// forgets `org_id = $1` still looks right in every other test: the data
// matrix passes. That forgotten filter matters anyway. It is our second
// guard, and the one a cache keys on (lesson 19.9). Only reading the code
// catches it, so this test does.
//
// The rules:
//   1. Every SQL statement anchors every business table it reads to the
//      company: through `x.org_id = $1`, or a chain of `x.org_id = y.org_id`
//      that ends at $1. Every INSERT puts $1 in org_id.
//   2. Only src/db/ opens connections (withDb, the pg driver). Tools reach
//      the database through forTenant, and every tool that queries uses it.
//   3. The company is set in one place, with set_config(..., $1, true).
//   4. The Worker never reads a database connection string.
//   5. No tool knows which tier or database its company is on.
//   6. No query sorts by a number it has turned into text (step 17).

import { describe, expect, it } from "vitest";

// Every source file of the Worker, as text. (The tests run inside the Workers
// runtime, which has no file system, so Vite bundles the text in.)
const SOURCES = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;
const files = Object.entries(SOURCES).map(([path, text]) => ({ path: path.replace("../", ""), text }));

// Every table with an org_id (test/role-check.test.ts proves this list
// matches the database).
const TENANT_TABLES = [
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
  "company_settings",
  "company_playbook",
  // Step 12: the bulk imports and what happened to each CSV row.
  "order_imports",
  "order_import_rows",
  // Step 13: the year-end sales reports.
  "sales_reports",
  "policy_documents",
  "policy_passages",
  // Step 20: billing.
  "company_plans",
  "checkout_sessions",
  "stripe_events",
  "staging.flat_sales",
  "staging.sales_1nf",
  "staging.orders_2nf",
  "staging.products_2nf",
  "staging.order_lines_2nf",
];
const TABLE = TENANT_TABLES.map((t) => t.replace(".", "\\.")).join("|");

// The SQL statements in a file: template literals that read or write a table.
function statements(text: string): string[] {
  return [...text.matchAll(/`([^`]*)`/g)].map((m) => m[1]).filter((s) => /\b(SELECT|INSERT|UPDATE|DELETE)\b/.test(s));
}

// Which tenant tables a statement uses but doesn't anchor to the company.
export function unanchored(sql: string): string[] {
  const problems: string[] = [];

  // INSERT INTO <table> (org_id, ...) VALUES ($1, ...) or SELECT $1...
  for (const m of sql.matchAll(new RegExp(`INSERT INTO\\s+(${TABLE})\\b([^;]*)`, "gi"))) {
    if (!/^\s*\(\s*org_id\b[^)]*\)\s*(VALUES\s*\(\s*\$1\b|SELECT\s+\$1\b)/i.test(m[2])) problems.push(`INSERT INTO ${m[1]}`);
  }

  // Tables read with FROM or JOIN, by alias (or by name when unaliased).
  const refs = [...sql.matchAll(new RegExp(`\\b(?:FROM|JOIN)\\s+(${TABLE})\\b(?:\\s+AS\\s+(\\w+))?`, "gi"))].map((m) => ({
    table: m[1],
    alias: m[2],
  }));
  // Equalities on org_id link aliases to each other and to $1.
  const parent = new Map<string, string>();
  const find = (x: string): string => (parent.get(x) ?? x) === x ? x : find(parent.get(x)!);
  const join = (a: string, b: string) => parent.set(find(a), find(b));
  for (const m of sql.matchAll(/\b(\w+)\.org_id\s*=\s*(?:(\$1)\b|(\w+)\.org_id\b)/g)) join(m[1], m[2] ?? m[3]);
  for (const m of sql.matchAll(/\$1(?:::\w+)?\s*=\s*(\w+)\.org_id\b/g)) join(m[1], "$1");
  for (const m of sql.matchAll(/\b(\w+)\.org_id\s*=\s*\$1::\w+/g)) join(m[1], "$1");

  // Unaliased tables need their own unqualified `org_id = $1`, one each.
  const unaliased = refs.filter((r) => !r.alias);
  const bareFilters = [...sql.matchAll(/(?<![.\w])org_id\s*=\s*\$1\b/g)].length;
  if (unaliased.length > bareFilters) problems.push(...unaliased.map((r) => `${r.table} (no org_id = $1)`));
  for (const ref of refs.filter((r) => r.alias)) {
    if (find(ref.alias!) !== find("$1")) problems.push(`${ref.table} AS ${ref.alias}`);
  }
  return problems;
}

describe("rule 1: every query is anchored to the company", () => {
  const sql = files.flatMap(({ path, text }) => statements(text).map((statement) => ({ path, statement })));
  const tenantSql = sql.filter(({ statement }) => new RegExp(`\\b(FROM|JOIN|INTO)\\s+(${TABLE})\\b`, "i").test(statement));

  it("finds the queries it checks (so a broken search can't pass by finding none)", () => {
    expect(tenantSql.length).toBeGreaterThanOrEqual(20); // 24 when step 6 was written
  });

  it.each(tenantSql.map(({ path, statement }) => [`${path}: ${statement.trim().split("\n")[0].slice(0, 60)}`, statement]))(
    "%s",
    (_label, statement) => {
      expect(unanchored(statement)).toEqual([]);
    },
  );

  // The checker itself must catch what it claims to.
  it.each([
    ["no company at all", "SELECT * FROM orders AS o WHERE o.order_date > $2", ["orders AS o"]],
    ["a join to a table that isn't anchored", "SELECT 1 FROM orders AS o JOIN customers AS c ON c.customer_id = o.customer_id WHERE o.org_id = $1", ["customers AS c"]],
    ["an unaliased table without its filter", "SELECT count(*) FROM customers", ["customers (no org_id = $1)"]],
    ["an insert without the company", "INSERT INTO orders (order_no, org_id) VALUES ($2, $1)", ["INSERT INTO orders"]],
  ])("catches %s", (_label, statement, expected) => {
    expect(unanchored(statement)).toEqual(expected);
  });
});

describe("rule 2: only src/db/ connects, and tools go through forTenant", () => {
  const outsideDb = files.filter((f) => !f.path.startsWith("src/db/"));

  it("calls withDb only inside src/db/", () => {
    expect(outsideDb.filter((f) => /\bwithDb\b/.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it("imports the pg driver only inside src/db/ (type imports aside)", () => {
    const importsPg = outsideDb.filter((f) => /^import\s+(?!type\b)[^;]*from\s+["']pg["']/m.test(f.text));
    expect(importsPg.map((f) => f.path)).toEqual([]);
  });

  it("wraps every tool's queries in forTenant", () => {
    const tools = files.filter((f) => f.path.startsWith("src/tools/"));
    const queriesWithout = tools.filter(
      (f) => /\bdb\.query\b|insertOrder\(|QUESTIONS\[|_SQL\b/.test(f.text) && !/\bforTenant\(\s*ctx\b/.test(f.text), // a formatter may wrap ctx onto its own line
    );
    expect(queriesWithout.map((f) => f.path)).toEqual([]);
  });
});

describe("rule 3: the company is set in one place, for one transaction", () => {
  it("calls set_config only in src/db/tenant.ts, with the company as $1 and true (transaction-local)", () => {
    const EXACT = "set_config('app.tenant_id', $1, true)";
    const calls = files.flatMap((f) => [...f.text.matchAll(/set_config\([^)]*\)/g)].map((m) => ({ path: f.path, call: m[0] })));
    expect(calls.length).toBeGreaterThan(0);
    // Any other form (false, a pasted-in value, another file) is listed here.
    expect(calls.filter((c) => c.path !== "src/db/tenant.ts" || c.call !== EXACT)).toEqual([]);
  });

  it("never sets anything for the whole session with SET (it would stay on a pooled connection)", () => {
    const sessionSets = files.filter((f) => /query\(\s*["'`]\s*SET\s+(?!LOCAL\b)/i.test(f.text));
    expect(sessionSets.map((f) => f.path)).toEqual([]);
  });
});

describe("rule 5: no tool knows which database it uses", () => {
  it("never mentions a tier, a database binding or the router in src/tools/ or src/sales/", () => {
    const tools = files.filter((f) => /^src\/(tools|sales)\//.test(f.path));
    expect(tools.length).toBeGreaterThan(10);
    const aware = tools.filter((f) => /\btier\b|HYPERDRIVE|\.database\b|databaseFor|\btenants\b|db\/(router|databases)/.test(f.text));
    expect(aware.map((f) => f.path)).toEqual([]);
  });
});

describe("rule 4: the Worker holds no connection string", () => {
  it("never reads DATABASE_URL or the test-only owner string", () => {
    const reads = files.filter((f) => /env\.(DATABASE_URL\w*|TEST_OWNER_DATABASE_URL)\b/.test(f.text));
    expect(reads.map((f) => f.path)).toEqual([]);
  });
});

// `SELECT seq::text AS seq ... ORDER BY seq` sorts the text, so 1000 comes
// before 999. Sorting by the table's own column (event_outbox.seq) is right.
describe("rule 6: a number sent as text is still sorted as a number", () => {
  const sortsText = (text: string) => {
    const asText = [...text.matchAll(/\b(?:\w+\.)?\w+::text AS (\w+)/gi)].map((m) => m[1]);
    return asText.filter((name) => new RegExp(`ORDER BY\\s+(?:[\\w.]+(?:\\s+(?:ASC|DESC))?,\\s*)*${name}\\b(?!\\.)`, "i").test(text));
  };
  it("recognises the mistake, and the right way", () => {
    expect(sortsText("SELECT seq::text AS seq FROM t ORDER BY seq DESC")).toEqual(["seq"]);
    expect(sortsText("SELECT seq::text AS seq FROM t ORDER BY name, seq")).toEqual(["seq"]);
    expect(sortsText("SELECT seq::text AS seq FROM t ORDER BY t.seq DESC")).toEqual([]);
  });
  it("no source file does it", () => {
    expect(files.flatMap((f) => sortsText(f.text).map((name) => `${f.path}: ${name}`))).toEqual([]);
  });
});
