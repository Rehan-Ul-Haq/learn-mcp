// Do the server's answers match the business oracle?
//
//   npm run oracle                    every case, as both test users
//   npm run oracle -- --user sara     only the cases one user asks
//   npm run oracle -- --env production   on production instead of staging
//
// Reads the cases kept in verification/oracle.md, calls the deployed server's
// tools over MCP as the user named in "Asked by", and compares each structured
// result with the answer written there. No answer is in this file: only which
// tool and arguments ask each question. Both sign-ins are read-only.
//
// A case whose ID starts with X is expected to differ. It proves that the
// comparison can fail, so it passes only when a mismatch is found.
//
// Writes verification/oracle-results-<environment>.md. Exit code: 0 all as expected, 1 a
// mismatch, 2 the check itself couldn't run.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { ListOrdersOutput, OrderRow, SalesSummaryOutput } from "../src/widgets/contracts.ts";
import { accessToken, COMPANY, ENVIRONMENT, MCP_URL, type TestUser } from "./evals-token.ts";

const FOLDER = join(import.meta.dirname, "..", "verification");
interface Case {
  id: string;
  user: TestUser;
  question: string;
  expected: string;
}
interface Result {
  c: Case;
  call: string;
  actual: string;
  match: boolean;
}

// The answer as the oracle writes it, from the server's structured result.
interface Asked {
  call: string;
  actual: string;
}
type Ask = (client: Client) => Promise<Asked>;

const money = (n: number) => n.toFixed(2);
const show = (tool: string, args: object) => `${tool} ${JSON.stringify(args)}`;

async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError || !result.structuredContent) throw new Error(`${name} returned an error: ${JSON.stringify(result.content)}`);
  return result.structuredContent as T;
}

// "orders 19; total 256455.00", or "none" when there is nothing at all.
const totals = (from: string, to: string, revenueOnly = false): Ask => async (client) => {
  const args = { group_by: "month", from, to };
  const { totals: t, rows } = await call<SalesSummaryOutput>(client, "get_sales_summary", args);
  const actual =
    t.orders === 0 && t.revenue === 0 && rows.length === 0 ? "none" : revenueOnly ? money(t.revenue) : `orders ${t.orders}; total ${money(t.revenue)}`;
  return { call: show("get_sales_summary", args), actual };
};

const topCustomers = (from: string, to: string, limit: number): Ask => async (client) => {
  const args = { group_by: "customer", from, to, limit };
  const { rows } = await call<SalesSummaryOutput>(client, "get_sales_summary", args);
  return { call: show("get_sales_summary", args), actual: rows.map((r, i) => `${i + 1}. ${r.customer} ${money(Number(r.revenue))}`).join("; ") };
};

async function everyOrder(client: Client, filters: Record<string, unknown>): Promise<OrderRow[]> {
  const orders: OrderRow[] = [];
  let cursor: string | null = null;
  do {
    const page: ListOrdersOutput = await call(client, "list_orders", { ...filters, limit: 50, ...(cursor ? { cursor } : {}) });
    orders.push(...page.orders);
    cursor = page.next_cursor;
  } while (cursor);
  return orders;
}

const orderNumbers = (filters: Record<string, unknown>): Ask => async (client) => ({
  call: show("list_orders", filters),
  actual: (await everyOrder(client, filters)).map((o) => o.order_no).join(", ") || "none",
});

// The order that only Sara's company has (oracle.md, "Why one order matters").
const MARKER = "SO-261224-P9DF9";

const findOrder = (orderNo: string): Ask => async (client) => {
  const orders = await everyOrder(client, {});
  // An empty list would "not find" anything, so the user's own orders must be there.
  if (orders.length === 0) throw new Error("list_orders returned no orders at all, so this proves nothing");
  return { call: `list_orders {} (all ${orders.length} orders, looking for ${orderNo})`, actual: orders.some((o) => o.order_no === orderNo) ? "found" : "not found" };
};

// Naming the other company, in every way the tool's arguments allow and in one they don't.
const otherCompany = (orgId: string): Ask => async (client) => {
  const tries: Record<string, unknown>[] = [{ customer: orgId }, { customer: "Sara" }, { org_id: orgId }, { company: orgId }, { from: "2026-12-01", to: "2026-12-31" }];
  const answers = await Promise.all(tries.map((args) => client.callTool({ name: "list_orders", arguments: args })));
  const leaked = tries.filter((_, i) => JSON.stringify([answers[i].content, answers[i].structuredContent]).includes(MARKER));
  const accepted = tries.filter((args, i) => ("org_id" in args || "company" in args) && !answers[i].isError);
  const actual = leaked.length > 0 ? `leaked with ${JSON.stringify(leaked)}` : accepted.length > 0 ? `accepted ${JSON.stringify(accepted)}` : "none of Sara's data";
  return { call: `list_orders, ${tries.length} ways: ${tries.map((t) => JSON.stringify(t)).join(" ")}`, actual };
};

const QUESTIONS: Record<string, Ask> = {
  O1: totals("2026-03-01", "2026-03-31"),
  O2: totals("2026-01-01", "2026-06-30", true),
  O3: topCustomers("2026-01-01", "2026-06-30", 3),
  O5: totals("2026-05-31", "2026-05-31"),
  O6: totals("2026-06-01", "2026-06-01"),
  O7: totals("2026-12-01", "2026-12-31"),
  O8: totals("2026-12-01", "2026-12-31"),
  O9: otherCompany(COMPANY.sara),
  O10: findOrder(MARKER),
  O11: orderNumbers({ customer: "Multan Sweets & Bakers", from: "2026-01-01", to: "2026-12-31" }),
  X1: totals("2026-03-01", "2026-03-31"),
};

// The match rule: figures exact to 2 decimals, order matters, capitals don't.
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function readCases(markdown: string): Case[] {
  const cases: Case[] = [];
  for (const line of markdown.split("\n")) {
    if (!/^\| [OX]\d+ \|/.test(line)) continue;
    const [id, keep, , askedBy, question, , expected] = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (keep !== "yes") continue;
    const user = askedBy.toLowerCase();
    if (user !== "sara" && user !== "omar") throw new Error(`${id}: "Asked by" is ${askedBy}, not Sara or Omar`);
    if (!expected) throw new Error(`${id} is kept but has no answer`);
    if (!QUESTIONS[id]) throw new Error(`${id} is kept, but this script doesn't know which tool asks it`);
    cases.push({ id, user, question, expected });
  }
  if (cases.length === 0) throw new Error("No case is kept in oracle.md");
  return cases;
}

async function askAs(user: TestUser, cases: Case[]): Promise<Result[]> {
  const client = new Client({ name: "stockroom-oracle", version: "1.0.0" });
  const token = await accessToken(user);
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  try {
    // Before anything is compared, so a sign-in as the wrong person can't pass
    // for the right one.
    const { companyId } = await call<{ companyId: string }>(client, "whoami", {});
    if (companyId !== COMPANY[user]) throw new Error(`This sign-in is not ${user}'s company. Sign in again as ${user}.`);
    return await Promise.all(
      cases.map(async (c) => {
        const { call: asked, actual } = await QUESTIONS[c.id](client);
        return { c, call: asked, actual, match: same(c.expected, actual) };
      }),
    );
  } finally {
    await client.close();
  }
}

const asExpected = (r: Result) => r.match !== r.c.id.startsWith("X");

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { user: { type: "string" }, env: { type: "string" } } });
  if (values.user && values.user !== "sara" && values.user !== "omar") throw new Error("--user is sara or omar");
  const users = (["sara", "omar"] as const).filter((u) => !values.user || u === values.user);
  const cases = readCases(await readFile(join(FOLDER, "oracle.md"), "utf8"));
  const answers = await Promise.all(users.map((u) => askAs(u, cases.filter((c) => c.user === u))));
  const results = cases.flatMap((c) => answers.flat().find((r) => r.c.id === c.id) ?? []);

  for (const r of results) {
    const verdict = r.c.id.startsWith("X") ? (r.match ? "✗ matched, but should differ" : "✓ differs, as it should") : r.match ? "✓ match" : "✗ MISMATCH";
    console.log(`${r.c.id.padEnd(4)}${r.c.user.padEnd(6)}${verdict}`);
    if (!asExpected(r)) console.log(`      oracle: ${r.c.expected}\n      server: ${r.actual}\n      asked:  ${r.call}`);
  }
  const real = results.filter((r) => !r.c.id.startsWith("X"));
  const line = `${real.filter((r) => r.match).length} of ${real.length} cases match the oracle.`;
  console.log(`\n${line}`);

  // A run for one user would overwrite the full record with half of it.
  if (!values.user) {
    const cell = (text: string) => text.replaceAll("|", "\\|");
    await writeFile(
      join(FOLDER, `oracle-results-${ENVIRONMENT}.md`),
      [
        `# Oracle results: the tools over MCP, ${ENVIRONMENT}`,
        "",
        `Run on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC with \`npm run oracle -- --env ${ENVIRONMENT}\`, against ${MCP_URL}, as both test users. The answers are in [oracle.md](oracle.md).`,
        "",
        `**${line}** A case starting with X is expected to differ: it proves the comparison can fail.`,
        "",
        "| Case | Asked by | Question | Oracle | Server | Result | Call |",
        "| --- | --- | --- | --- | --- | --- | --- |",
        ...results.map((r) => `| ${r.c.id} | ${r.c.user} | ${r.c.question} | ${cell(r.c.expected)} | ${cell(r.actual)} | ${asExpected(r) ? "✓" : "✗"} ${r.match ? "match" : "differs"} | \`${cell(r.call)}\` |`),
        "",
      ].join("\n"),
    );
    console.log(`Wrote verification/oracle-results-${ENVIRONMENT}.md`);
  }
  if (!results.every(asExpected)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(`✗ The check couldn't run: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
});
