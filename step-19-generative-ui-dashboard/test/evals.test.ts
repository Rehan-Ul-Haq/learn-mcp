// The evals' own checks: the case set is sound and the grader is right. The
// evals themselves call a real model, cost money and never run here.

import { describe, expect, it } from "vitest";
import set from "../evals/cases.json";
import { type EvalCase, type EvalSet, grade, missingFacts } from "../scripts/evals-grade";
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
