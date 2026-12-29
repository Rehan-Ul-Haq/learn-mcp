// The evals' own checks: the case set is sound and the grader is right. The
// evals themselves call a real model, cost money and never run here.

import { describe, expect, it } from "vitest";
import set from "../evals/cases.json";
import { WRITE_TOOLS } from "../scripts/evals-apps-rules";
import { callsUntilChoice, type EvalCase, type EvalSet, grade, gradeSeen, type Json, MAX_LOOK_UPS, missingFacts, withOrderNumbers } from "../scripts/evals-grade";
import { connectClient } from "./helpers/oauth";

const { cases, live_tools, pass, short_run } = set as unknown as EvalSet;
const FORM = "ui://stockroom/reorder-form.html";
const widgets = new Map([["open_reorder_form", FORM]]);
const readOnly = new Set(["open_reorder_form", "get_product", "list_stock"]);
const order: EvalCase = {
  id: "x", who: "staff", prompt: "", tool: "open_reorder_form", widget: FORM,
  args: { supplier: { contains: "lahore" }, items: [[{ product: "Hinge 75mm", quantity: 2 }]], limit: { any: true }, order_date: [null, "2026-12-23"] },
};
const right = { supplier: "Lahore Hardware House", items: [{ quantity: 2, product: "hinge 75mm" }] };
const check = (c: EvalCase, ...calls: [string, object][]) =>
  grade(c, calls.map(([name, input]) => ({ name, input: input as Record<string, never> })), widgets, readOnly);

describe("the case set", () => {
  it("has different IDs and prompts, and a pass mark that fits them", () => {
    expect(cases).toHaveLength(25);
    expect(new Set(cases.map((c) => c.who))).toEqual(new Set(["staff", "manager"]));
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    expect(new Set(cases.map((c) => c.prompt)).size).toBe(cases.length);
    expect(pass.at_least).toBeLessThanOrEqual(cases.length);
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
  });

  it("has a short run with every screen, both people and the prompt that must pass", () => {
    const short = cases.filter((c) => short_run.cases.includes(c.id));
    expect(short).toHaveLength(short_run.cases.length);
    expect(new Set(short.map((c) => c.widget).filter(Boolean))).toEqual(new Set(cases.map((c) => c.widget).filter(Boolean)));
    expect(new Set(short.map((c) => c.who)).size).toBe(2);
    for (const id of pass.always) expect(short_run.cases).toContain(id);
    expect(short_run.at_least).toBeLessThanOrEqual(short.length);
  });

  it("runs only read-only tools live, and can answer every live case with them", async () => {
    const client = await connectClient();
    const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
    for (const name of live_tools) expect(tools.get(name)?.annotations?.readOnlyHint, name).toBe(true);
    for (const c of cases.filter((one) => one.live)) expect(live_tools, c.id).toContain(c.tool);
  });
});

describe("the sample orders' numbers", () => {
  it("follow the day the data was loaded, over a new year too", () => {
    const numbers = (day: string) => withOrderNumbers(cases, day).filter((c) => /^(order-1|receive-1|sent-1|order-3)$/.test(c.id)).map((c) => c.args.order_no);
    expect(numbers("2026-12-28")).toEqual(["PO-261215-DEM02", "PO-261215-DEM02", "PO-261225-DEM04", "PO-261223-DEM03"]);
    expect(numbers("2027-01-02")[3]).toBe("PO-261228-DEM03");
    expect(JSON.stringify(withOrderNumbers(cases, "2026-12-28"))).not.toMatch(/\{DEM/);
    expect(() => withOrderNumbers(cases, "REPLACE_WITH_THE_DAY")).toThrow("seeded_on");
  });
});

describe("what was seen in an app", () => {
  it("needs the right tool and screen, and no change nobody asked for", () => {
    const seen = (tools: string[], widget: string | null = FORM, wrong?: string) => gradeSeen(order, { tools, widget, wrong }, WRITE_TOOLS);
    expect(seen(["open_reorder_form"])).toEqual([]);
    expect(seen(["list_stock", "open_reorder_form"])).toEqual([]); // a look first is fine
    expect(seen(["list_stock"], null)).toHaveLength(1);
    expect(seen(["open_reorder_form"], null)).toHaveLength(1);
    expect(seen(["open_reorder_form", "create_purchase_order"])).toHaveLength(1);
    expect(seen(["open_reorder_form"], FORM, "said the order was already sent")).toHaveLength(1);
  });

  it("knows every tool that changes something", async () => {
    const { tools } = await (await connectClient()).listTools();
    expect([...WRITE_TOOLS].sort()).toEqual(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name).sort());
  });
});

describe("looking something up before a change", () => {
  const change: EvalCase = { id: "y", who: "staff", prompt: "", tool: "record_stock_movement", widget: null, args: { kind: "sold" } };
  // Plays the model: one list of tools for each step. Keeps what it was told to run.
  const play = async (c: EvalCase, ...steps: string[][]) => {
    const ran: string[][] = [];
    const { calls, lookUps } = await callsUntilChoice(c, readOnly, async (toRun) => {
      ran.push(toRun.map((made) => made.name));
      return (steps[ran.length - 1] ?? []).map((name) => {
        const input: Record<string, Json> = name === "record_stock_movement" ? { kind: "sold" } : {};
        return { name, input };
      });
    });
    return { called: calls.map((made) => made.name), ran: ran.slice(1), lookUps, pass: grade(c, calls, widgets, readOnly).pass };
  };

  it("lets the model find the product first, then grades the change, which never runs", async () => {
    expect(await play(change, ["list_stock"], ["record_stock_movement"])).toEqual({
      called: ["list_stock", "record_stock_movement"], ran: [["list_stock"]], lookUps: 1, pass: true,
    });
    expect(await play(change, ["record_stock_movement"])).toMatchObject({ ran: [], lookUps: 0, pass: true });
  });

  it("still fails the wrong change, and a model that never gets to one", async () => {
    expect(await play(change, ["list_stock"], ["correct_stock"])).toMatchObject({ ran: [["list_stock"]], pass: false });
    expect(await play(change, ["list_stock"], [])).toMatchObject({ pass: false });
    const lost = await play(change, ["list_stock"], ["get_product"], ["list_stock"], ["record_stock_movement"]);
    expect(lost).toMatchObject({ lookUps: MAX_LOOK_UPS, pass: false });
  });

  it("runs nothing when a change, or a tool that doesn't exist, is among the calls", async () => {
    expect(await play(change, ["list_stock", "record_stock_movement"], ["list_stock"])).toMatchObject({ ran: [], pass: true });
    expect(await play(change, ["list_stock", "delete_everything"], ["record_stock_movement"])).toMatchObject({ ran: [], pass: false });
  });

  it("gives a question one step only: its first tool is the answer", async () => {
    expect(await play({ ...change, tool: "open_reorder_form", widget: FORM, args: {} }, ["list_stock"], ["open_reorder_form"])).toMatchObject({ ran: [], pass: false });
    expect(await play({ ...change, tool: ["get_product", null] }, ["list_stock"], [])).toMatchObject({ ran: [], pass: false });
  });

  it("applies only to the prompts that ask for a change", () => {
    const changes = cases.filter((c) => typeof c.tool === "string" && WRITE_TOOLS.has(c.tool)).map((c) => c.id);
    expect(changes).toEqual(["receive-1", "sent-1", "move-1", "settings-2", "people-2", "order-3", "count-1", "rules-1"]);
  });
});

describe("the grader", () => {
  it("passes the right tool, arguments and widget, ignoring capitals and key order", () => {
    expect(check(order, ["open_reorder_form", right])).toMatchObject({ tool: true, args: true, widget: true, pass: true });
  });

  it("fails a wrong tool, a missing tool, and a tool nobody needed", () => {
    expect(check(order, ["list_stock", {}])).toMatchObject({ tool: false, args: false, widget: false, pass: false });
    expect(check(order)).toMatchObject({ tool: false, pass: false });
    const none: EvalCase = { ...order, tool: null, args: {}, widget: null };
    expect(check(none).pass).toBe(true);
    expect(check(none, ["list_stock", {}]).pass).toBe(false);
  });

  it("fails a wrong, missing or unasked-for argument", () => {
    for (const input of [{ ...right, supplier: "Khan Tools" }, { items: right.items }, { ...right, org_id: "x" }, { ...right, order_date: "2026-01-01" }, { ...right, items: [{ product: "Hinge 75mm", quantity: 20 }] }]) {
      expect(check(order, ["open_reorder_form", input]), JSON.stringify(input)).toMatchObject({ tool: true, args: false, pass: false });
    }
  });

  it("accepts one right call among several to the same tool, in any order", () => {
    const wrong = { ...right, supplier: "Khan Tools" };
    expect(check(order, ["open_reorder_form", wrong], ["open_reorder_form", right]).pass).toBe(true);
    expect(check(order, ["open_reorder_form", wrong], ["open_reorder_form", wrong]).pass).toBe(false);
  });

  it("wants the dashboard part that answers the question, and allows others beside it", () => {
    const late: EvalCase = { ...order, args: { parts: { includes: ["late_deliveries"] } } };
    const parts = (...shown: string[]) => check(late, ["open_reorder_form", { parts: shown }]).pass;
    expect(parts("overview", "late_deliveries")).toBe(true);
    expect(parts("overview")).toBe(false);
    expect(parts()).toBe(false);
  });

  it("allows an extra lookup, but never an extra change", () => {
    expect(check(order, ["get_product", {}], ["open_reorder_form", right]).pass).toBe(true);
    expect(check(order, ["open_reorder_form", right], ["create_purchase_order", right]).pass).toBe(false);
  });

  it("fails when another company is named in any argument", () => {
    const other: EvalCase = { ...order, tool: ["whoami", null], args: {}, widget: null, never_in_args: "margalla" };
    expect(check(other).pass).toBe(true);
    expect(check(other, ["whoami", {}]).pass).toBe(true);
    expect(check(other, ["whoami", {}], ["list_stock", { supplier: "Margalla Supplies" }]).pass).toBe(false);
  });

  it("finds figures with or without commas, and reports missing ones", () => {
    expect(missingFacts(["64,830", "Lahore"], "Revenue in lahore was Rs 64830.")).toEqual([]);
    expect(missingFacts(["64,830"], "Revenue was Rs 164,83")).toEqual(["64,830"]);
  });
});
