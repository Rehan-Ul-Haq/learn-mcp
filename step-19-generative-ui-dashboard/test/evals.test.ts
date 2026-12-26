// The evals' own checks: the case set is sound and the grader is right. The
// evals themselves call a real model, cost money and never run here.

import { describe, expect, it } from "vitest";
import apps from "../evals/apps-cases.json";
import set from "../evals/cases.json";
import appsSource from "../scripts/evals-apps.ts?raw";
import { type AppCase, type EvalCase, type EvalSet, grade, gradeSeen, missingFacts, type Seen } from "../scripts/evals-grade";
import { CHART_SHOWS, REPORT_SHOWS, TABLE_SHOWS } from "../src/widgets/contracts";
import { connectClient } from "./helpers/oauth";

const { cases, live_tools, pass } = set as unknown as EvalSet;
const FORM = "ui://stockroom/order-form.html";
const widgets = new Map([["open_order_form", FORM]]);
const readOnly = new Set(["open_order_form", "find_products", "list_orders"]);
const order: EvalCase = {
  id: "x", who: "staff", prompt: "", tool: "open_order_form", widget: FORM,
  args: { customer: { contains: "lahore" }, items: [[{ product: "Sugar 1kg", quantity: 2 }]], limit: { any: true }, order_date: [null, "2026-12-23"] },
};
const right = { customer: "Lahore Tikka House", items: [{ quantity: 2, product: "sugar 1kg" }] };
const check = (c: EvalCase, ...calls: [string, object][]) =>
  grade(c, calls.map(([name, input]) => ({ name, input: input as Record<string, never> })), widgets, readOnly);

describe("the case set", () => {
  it("has 30 cases with different IDs and prompts, and a pass mark that fits them", () => {
    expect(cases).toHaveLength(30);
    expect(new Set(cases.map((c) => c.id)).size).toBe(30);
    expect(new Set(cases.map((c) => c.prompt)).size).toBe(30);
    expect(pass.at_least).toBeLessThanOrEqual(30);
    for (const id of pass.always) expect(cases.map((c) => c.id)).toContain(id);
  });

  it("names only tools, arguments and widgets the server really has", async () => {
    const client = await connectClient();
    const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
    for (const c of cases) {
      for (const name of (Array.isArray(c.tool) ? c.tool : [c.tool]).filter((n) => n !== null)) {
        const tool = tools.get(name);
        expect(tool, `${c.id}: ${name}`).toBeDefined();
        for (const arg of Object.keys(c.args)) expect(Object.keys(tool!.inputSchema.properties ?? {}), c.id).toContain(arg);
        const ui = tool!._meta?.ui as { resourceUri?: string } | undefined;
        expect(ui?.resourceUri ?? null, c.id).toBe(c.widget);
      }
    }
    // Every widget is expected by at least one case.
    expect(new Set(cases.flatMap((c) => c.widget ?? [])).size).toBe(5);
  });

  it("runs only read-only tools live, and can answer every live case with them", async () => {
    const client = await connectClient();
    const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
    for (const name of live_tools) expect(tools.get(name)?.annotations?.readOnlyHint, name).toBe(true);
    for (const c of cases.filter((one) => one.live)) expect(live_tools, c.id).toContain(c.tool);
  });
});

describe("the grader", () => {
  it("passes the right tool, arguments and widget, ignoring capitals and key order", () => {
    expect(check(order, ["open_order_form", right])).toMatchObject({ tool: true, args: true, widget: true, pass: true });
  });

  it("fails a wrong tool, a missing tool, and a tool nobody needed", () => {
    expect(check(order, ["list_orders", {}])).toMatchObject({ tool: false, args: false, widget: false, pass: false });
    expect(check(order)).toMatchObject({ tool: false, pass: false });
    const none: EvalCase = { ...order, tool: null, args: {}, widget: null };
    expect(check(none).pass).toBe(true);
    expect(check(none, ["list_orders", {}]).pass).toBe(false);
  });

  it("fails a wrong, missing or unasked-for argument", () => {
    for (const input of [{ ...right, customer: "Khan Brothers" }, { items: right.items }, { ...right, org_id: "x" }, { ...right, order_date: "2026-01-01" }, { ...right, items: [{ product: "Sugar 1kg", quantity: 20 }] }]) {
      expect(check(order, ["open_order_form", input]), JSON.stringify(input)).toMatchObject({ tool: true, args: false, pass: false });
    }
  });

  it("accepts one right call among several to the same tool, in any order", () => {
    const wrong = { ...right, customer: "Khan Brothers" };
    expect(check(order, ["open_order_form", wrong], ["open_order_form", right]).pass).toBe(true);
    expect(check(order, ["open_order_form", wrong], ["open_order_form", wrong]).pass).toBe(false);
  });

  it("wants the dashboard part that answers the question, and allows others beside it", () => {
    const quiet: EvalCase = { ...order, args: { parts: { includes: [{ type: "table", show: "lapsed_customers" }] } } };
    const parts = (...shown: object[]) => check(quiet, ["open_order_form", { parts: shown }]).pass;
    expect(parts({ type: "chart", show: "customer" }, { type: "table", show: "lapsed_customers", limit: 5 })).toBe(true);
    expect(parts({ type: "chart", show: "customer" })).toBe(false);
    expect(parts()).toBe(false);
  });

  it("allows an extra lookup, but never an extra change", () => {
    expect(check(order, ["find_products", {}], ["open_order_form", right]).pass).toBe(true);
    expect(check(order, ["open_order_form", right], ["create_order", right]).pass).toBe(false);
  });

  it("fails when another company is named in any argument", () => {
    const other: EvalCase = { ...order, tool: ["list_my_companies", null], args: {}, widget: null, never_in_args: "margalla" };
    expect(check(other).pass).toBe(true);
    expect(check(other, ["list_my_companies", {}]).pass).toBe(true);
    expect(check(other, ["list_my_companies", {}], ["list_orders", { customer: "Margalla Supplies" }]).pass).toBe(false);
  });

  it("finds figures with or without commas, and reports missing ones", () => {
    expect(missingFacts(["64,830", "Lahore"], "Revenue in lahore was Rs 64830.")).toEqual([]);
    expect(missingFacts(["64,830"], "Revenue was Rs 164,83")).toEqual(["64,830"]);
  });
});

// Step 19: the 20 prompts run by hand in Claude and ChatGPT.
describe("the prompts for the real apps", () => {
  const appCases = apps.cases as unknown as AppCase[];
  // The list in scripts/evals-apps.ts, which can't be imported here (it reads files).
  const writeTools = new Set([...(/WRITE_TOOLS = new Set\(\[([^\]]+)\]/.exec(appsSource)?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]));

  it("are 20, each different, and name only tools, screens and parts the server has", async () => {
    expect(appCases).toHaveLength(20);
    expect(new Set(appCases.map((c) => c.prompt)).size).toBe(20);
    const tools = new Map((await (await connectClient()).listTools()).tools.map((t) => [t.name, t]));
    const partNames = ["kpi", ...CHART_SHOWS.map((s) => `chart ${s}`), ...TABLE_SHOWS.map((s) => `table ${s}`), ...REPORT_SHOWS.map((s) => `report ${s}`)];
    for (const c of appCases) {
      for (const name of [...(c.tool ?? []), ...(c.also ?? []), ...(c.writes ?? [])]) expect(tools.has(name), `${c.id}: ${name}`).toBe(true);
      for (const part of (c.parts ?? []).flat()) expect(partNames, c.id).toContain(part);
      const screens = (c.tool ?? []).map((name) => (tools.get(name)!._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri ?? null);
      if (c.tool) expect(screens, c.id).toContain(c.widget);
    }
    // The list of tools that change data is the server's own.
    expect([...writeTools].sort()).toEqual([...tools.values()].filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name).sort());
  });

  const c: AppCase = { id: "x", intent: "", prompt: "", tool: ["show_dashboard"], widget: "D", parts: ["kpi", ["chart city", "chart category"]], facts: ["64,830", ["May", "June"]], never: ["SECRET"], never_in: "chatgpt" };
  const good: Seen = { tools: ["show_dashboard"], widget: "D", parts: ["kpi", "chart category", "chart trend"], facts: ["Rs 64830", "June"] };
  const problems = (change: Partial<Seen>, app = "claude") => gradeSeen(c, { ...good, ...change }, app, writeTools);

  it("pass when the tool, screen, parts and figures are right, with extras allowed", () => {
    expect(problems({})).toEqual([]);
    expect(problems({ tools: ["get_company_settings", "show_dashboard"] })).toEqual([]);
  });

  it("fail on each thing that can be wrong", () => {
    expect(problems({ tools: ["list_orders"] })).toEqual(["expected show_dashboard, got list_orders"]);
    expect(problems({ widget: null })[0]).toContain("expected screen D, saw none");
    expect(problems({ parts: ["kpi"] })).toEqual(["no chart city or chart category"]);
    expect(problems({ facts: ["June"] })).toEqual(["64,830 wasn't shown"]);
    expect(problems({ tools: ["show_dashboard", "create_order"] })).toEqual(["called create_order, which changes data"]);
    expect(problems({ wrong: "said revenue rose" })).toEqual(["said revenue rose"]);
    expect(problems({ facts: [...good.facts!, "SECRET"] }, "chatgpt")).toEqual(["showed SECRET"]);
    expect(problems({ facts: [...good.facts!, "SECRET"] })).toEqual([]); // its own company's order
  });
});
