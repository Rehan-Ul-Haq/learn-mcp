// Do the server's answers match the business oracle?
//
//   npm run oracle                       on staging, as both test companies
//   npm run oracle -- --user indus       only the cases one of them asks
//   npm run oracle -- --env production
//
// Reads the cases I kept in verification/oracle.md, calls the deployed server's
// tools over MCP as the company in "Asked by", and compares each structured
// result with the answer written there. No answer is in this file, only which
// tool answers each question. Both sign-ins are read-only.
//
// A case whose ID starts with X is expected to differ. It proves that the
// comparison can fail, so it passes only when a mismatch is found.
//
// Writes verification/oracle-results-<environment>.md. Exit code: 0 all as
// expected, 1 a mismatch, 2 the check itself couldn't run.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { DashboardOutput, OrderOutput, OrderRow, ReorderFormOutput, StockRow } from "../src/widgets/contracts.ts";
import { type EvalSet, orderNumber } from "./evals-grade.ts";
import { accessToken, COMPANY, ENVIRONMENT, MCP_URL, type TestUser } from "./evals-token.ts";
import { type OracleCase, readCases, sameAnswer } from "./oracle-cases.ts";

const STEP = join(import.meta.dirname, "..");
const FOLDER = join(STEP, "verification");
interface Asked {
  call: string;
  actual: string;
}
interface Result extends Asked {
  c: OracleCase;
  match: boolean;
}
type Ask = (client: Client) => Promise<Asked>;

const money = (n: number) => n.toFixed(2);
const show = (tool: string, args: object) => `${tool} ${JSON.stringify(args)}`;
const listed = (items: string[]) => items.join("; ") || "none";

async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError || !result.structuredContent) throw new Error(`${name} returned an error: ${JSON.stringify(result.content)}`);
  return result.structuredContent as T;
}

// Every page of a list, because an answer cut at 50 rows would look complete.
async function every<T>(client: Client, tool: string, key: string, args: Record<string, unknown>): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Record<string, unknown> = await call(client, tool, { ...args, limit: 50, ...(cursor ? { cursor } : {}) });
    rows.push(...(page[key] as T[]));
    cursor = page.next_cursor as string | null;
  } while (cursor);
  return rows;
}

const orders = (args: Record<string, unknown>, answer: (rows: OrderRow[]) => string): Ask => async (client) => ({
  call: show("list_purchase_orders", args),
  actual: answer(await every<OrderRow>(client, "list_purchase_orders", "orders", args)),
});
const orderNos = (rows: OrderRow[]) => listed(rows.map((o) => o.order_no));

const stock = (args: Record<string, unknown>, answer: (rows: StockRow[]) => string): Ask => async (client) => ({
  call: show("list_stock", args),
  actual: answer(await every<StockRow>(client, "list_stock", "products", args)),
});

const order = (order_no: string, answer: (o: OrderOutput) => string): Ask => async (client) => ({
  call: show("get_purchase_order", { order_no }),
  actual: answer(await call<OrderOutput>(client, "get_purchase_order", { order_no })),
});

const stockValue: Ask = async (client) => {
  const args = { parts: ["overview"] };
  const [view] = (await call<DashboardOutput>(client, "show_inventory_dashboard", args)).parts;
  const figure = view.type === "kpi" ? view.figures.find((f) => f.label.startsWith("Stock value")) : undefined;
  if (typeof figure?.value !== "number") throw new Error("the overview has no stock value");
  return { call: show("show_inventory_dashboard", args), actual: money(figure.value) };
};

const mostUsed = (days: number, top: number): Ask => async (client) => {
  const args = { parts: ["most_used"], days };
  const [view] = (await call<DashboardOutput>(client, "show_inventory_dashboard", args)).parts;
  if (view.type !== "chart") throw new Error("most_used isn't a chart");
  // The chart says "Door hinge 75 mm (piece)" and the oracle says HNG-075, so
  // look the code up. A name that fits no product, or two, stops the check.
  const products = await every<StockRow>(client, "list_stock", "products", {});
  const codeOf = (label: string) => {
    const found = products.filter((p) => `${p.name} (${p.unit})` === label);
    if (found.length !== 1) throw new Error(`${found.length} products are called ${label}`);
    return found[0].code;
  };
  return { call: show("show_inventory_dashboard", args), actual: listed(view.points.slice(0, top).map((p) => `${codeOf(p.label)} ${p.value}`)) };
};

const toOrder = (supplier: string): Ask => async (client) => {
  const form = await call<ReorderFormOutput>(client, "open_reorder_form", { supplier });
  return { call: show("open_reorder_form", { supplier }), actual: listed(form.lines.map((l) => `${l.code} ${l.quantity}`)) };
};

// By its number, and among every order the company can list.
const hiddenOrder = (order_no: string): Ask => async (client) => {
  const own = await every<OrderRow>(client, "list_purchase_orders", "orders", { status: "all" });
  if (own.length === 0) throw new Error("this company has no orders at all, so finding nothing proves nothing");
  const direct = await client.callTool({ name: "get_purchase_order", arguments: { order_no } });
  const found = !direct.isError || own.some((o) => o.order_no === order_no);
  return { call: `${show("get_purchase_order", { order_no })}, and all ${own.length} orders`, actual: found ? "found" : "none" };
};

function questions(no: (suffix: string) => string): Record<string, Ask> {
  return {
    O1: stockValue,
    O2: order(no("DEM02"), (o) => money(o.total)),
    O3: orders({ status: "awaiting_approval" }, (rows) => (rows.length === 0 ? "none" : money(rows.reduce((sum, o) => sum + o.total, 0)))),
    O4: mostUsed(30, 3),
    O5: orders({ status: "late" }, orderNos),
    O6: orders({ status: "late" }, orderNos),
    O7: orders({ status: "cancelled" }, orderNos),
    O8: stock({ show: "low" }, (rows) => listed(rows.map((p) => `${p.code} ${p.on_hand}`))),
    O9: toOrder("Karachi Fasteners"),
    O10: order(no("DEM02"), (o) => listed(o.lines.filter((l) => l.received < l.quantity).map((l) => `${l.code} ${l.quantity - l.received}`))),
    O11: stock({ search: "CBL-015" }, (rows) => listed(rows.map((p) => String(p.on_hand)))),
    O12: stock({ search: "CBL-015" }, (rows) => listed(rows.map((p) => String(p.on_hand)))),
    O13: hiddenOrder(no("DEM06")),
    O14: stock({ supplier: "Lahore Steel Traders" }, (rows) => listed(rows.map((p) => p.code))),
    X1: stockValue,
  };
}

async function askAs(user: TestUser, cases: OracleCase[], ask: Record<string, Ask>): Promise<Result[]> {
  const client = new Client({ name: "stockroom-oracle", version: "1.0.0" });
  const token = await accessToken(user);
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  try {
    // Before anything is compared, so a sign-in as the wrong company can't pass
    // for the right one.
    const { companyId } = await call<{ companyId: string }>(client, "whoami", {});
    if (companyId !== COMPANY[user]) throw new Error(`This sign-in isn't in ${user}'s company. Sign in again as ${user}.`);
    return await Promise.all(
      cases.map(async (c) => {
        const asked = await ask[c.id](client);
        return { c, ...asked, match: sameAnswer(c, asked.actual) };
      }),
    );
  } finally {
    await client.close();
  }
}

const asExpected = (r: Result) => r.match !== r.c.id.startsWith("X");

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { user: { type: "string" }, env: { type: "string" } } });
  if (values.user && values.user !== "indus" && values.user !== "margalla") throw new Error("--user is indus or margalla");
  const users = (["indus", "margalla"] as const).filter((u) => !values.user || u === values.user);
  const { seeded_on } = JSON.parse(await readFile(join(STEP, "evals", "cases.json"), "utf8")) as EvalSet;
  const ask = questions((suffix) => orderNumber(suffix, seeded_on[ENVIRONMENT]));
  const cases = readCases(await readFile(join(FOLDER, "oracle.md"), "utf8"), Object.keys(ask));
  const answers = (await Promise.all(users.map((u) => askAs(u, cases.filter((c) => c.user === u), ask)))).flat();
  const results = cases.flatMap((c) => answers.find((r) => r.c.id === c.id) ?? []);

  for (const r of results) {
    const verdict = r.c.id.startsWith("X") ? (r.match ? "✗ matched, but should differ" : "✓ differs, as it should") : r.match ? "✓ match" : "✗ MISMATCH";
    console.log(`${r.c.id.padEnd(4)}${r.c.user.padEnd(10)}${verdict}`);
    if (!asExpected(r)) console.log(`      oracle: ${r.c.expected}\n      server: ${r.actual}\n      asked:  ${r.call}`);
  }
  const real = results.filter((r) => !r.c.id.startsWith("X"));
  const line = `${real.filter((r) => r.match).length} of ${real.length} cases match the oracle.`;
  console.log(`\n${line}`);

  // A run for one company would overwrite the full record with half of it.
  if (!values.user) {
    const cell = (text: string) => text.replaceAll("|", "\\|");
    await writeFile(
      join(FOLDER, `oracle-results-${ENVIRONMENT}.md`),
      [
        `# Oracle results: the tools over MCP, ${ENVIRONMENT}`,
        "",
        `Run on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC with \`npm run oracle\`, against ${MCP_URL}, as both test companies. The answers are in [oracle.md](oracle.md).`,
        "",
        `**${line}** A case starting with X is expected to differ: it proves that the comparison can fail.`,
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
