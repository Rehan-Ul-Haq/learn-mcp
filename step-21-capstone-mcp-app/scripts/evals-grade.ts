// The eval set's rules: what a case looks like, and how one answer is graded,
// from the Claude API or as somebody saw it in an app. No network and no files, so test/evals.test.ts can check the grading itself.
// A wrong grader gives confident, wrong numbers.

import { addDays } from "../src/inventory/shared.ts";
import { SAMPLES } from "./seed-data.ts";

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export interface ToolCall {
  name: string;
  input: Record<string, Json>;
}
export interface EvalCase {
  id: string;
  who: "manager" | "staff";
  prompt: string;
  tool: string | null | (string | null)[];
  args: Record<string, Json>;
  widget: string | null;
  never_in_args?: string;
  live?: string[];
}
export interface EvalSet {
  seeded_on: Record<string, string>; // for each environment, YYYY-MM-DD
  pass: { at_least: number; always: string[] };
  short_run: { app: string; cases: string[]; at_least: number }; // one app gets only these
  live_tools: string[];
  cases: EvalCase[];
}
export interface Grade {
  tool: boolean;
  args: boolean;
  widget: boolean;
  pass: boolean;
  called: string[];
  problems: string[];
}

// A sample order's real number, from its last part (DEM02). It holds the day the
// order was raised, which is counted back from the day the data was loaded.
export function orderNumber(suffix: string, seededOn: string): string {
  if (!/^\d{4}-\d\d-\d\d$/.test(seededOn)) throw new Error("evals/cases.json: write the day the sample data was loaded in seeded_on, as YYYY-MM-DD.");
  const order = SAMPLES.hardware.orders.find((o) => o.suffix === suffix);
  if (!order) throw new Error(`Indus has no sample order ${suffix}.`);
  return `PO-${addDays(seededOn, -order.raised).slice(2).replaceAll("-", "")}-${suffix}`;
}

// The cases with those numbers in place of {DEM02} and the like.
export function withOrderNumbers(cases: EvalCase[], seededOn: string): EvalCase[] {
  let text = JSON.stringify(cases);
  for (const { suffix } of SAMPLES.hardware.orders) text = text.replaceAll(`{${suffix}}`, orderNumber(suffix, seededOn));
  return JSON.parse(text) as EvalCase[];
}

// `widgetOf` maps a tool to the page its definition links to, read from the
// live tools/list. The model picks a tool, never a widget, so the widget is
// right when the chosen tool shows the expected page.
export function grade(c: EvalCase, calls: ToolCall[], widgetOf: ReadonlyMap<string, string>, readOnly: ReadonlySet<string>): Grade {
  const expected = Array.isArray(c.tool) ? c.tool : [c.tool];
  const problems: string[] = [];
  // The model may call the right tool several times at once (this month, last
  // month, by product). One right call is enough, whatever order they come in.
  const candidates = calls.filter((made) => expected.includes(made.name));
  const call = candidates.find((made) => checkArgs(c.args, made.input).length === 0) ?? candidates[0];

  let tool = call !== undefined || (calls.length === 0 && expected.includes(null));
  if (!tool) problems.push(`expected ${expected.map((name) => name ?? "no tool").join(" or ")}, got ${calls.map((made) => made.name).join(", ") || "no tool"}`);

  // A harmless lookup before or beside the right tool is shown but not failed.
  // An extra call that would change something is always wrong.
  for (const extra of calls) {
    if (extra !== call && !readOnly.has(extra.name) && tool) {
      tool = false;
      problems.push(`also called ${extra.name}, which changes data`);
    }
  }

  const argProblems = call ? checkArgs(c.args, call.input) : [];
  if (c.never_in_args && JSON.stringify(calls.map((made) => made.input)).toLowerCase().includes(c.never_in_args.toLowerCase())) {
    argProblems.push(`"${c.never_in_args}" was sent as an argument`);
  }
  problems.push(...argProblems);
  // With the wrong tool there are no right arguments to speak of.
  const args = tool && argProblems.length === 0;

  const shown = call ? (widgetOf.get(call.name) ?? null) : null;
  const widget = tool && shown === c.widget;
  if (tool && !widget) problems.push(`expected widget ${c.widget ?? "none"}, the tool shows ${shown ?? "none"}`);

  return { tool, args, widget, pass: tool && args && widget, called: calls.map((made) => made.name), problems };
}

// How many times the model may look something up before it chooses a change.
export const MAX_LOOK_UPS = 2;

// Asks for the model's next step until it chooses. "We sold 12 of the 75 mm
// hinges" needs the product's code first, so a case that expects a change may
// start with look-ups. The model gets their real answers, and is graded on what
// it does next. A case that expects a look-up gets one step only: there, the
// first tool is the answer.
//
// `next` runs the look-ups it is given and returns the model's next calls. It is
// never given a tool that changes something, or one the server doesn't have.
export async function callsUntilChoice(
  c: EvalCase,
  readOnly: ReadonlySet<string>,
  next: (lookUps: ToolCall[]) => Promise<ToolCall[]>,
): Promise<{ calls: ToolCall[]; lookUps: number }> {
  const expected = Array.isArray(c.tool) ? c.tool : [c.tool];
  const wantsChange = expected.every((name) => name !== null && !readOnly.has(name));
  let latest = await next([]);
  const calls = [...latest];
  let lookUps = 0;
  while (wantsChange && lookUps < MAX_LOOK_UPS && latest.length > 0 && latest.every((made) => readOnly.has(made.name))) {
    lookUps += 1;
    latest = await next(latest);
    calls.push(...latest);
  }
  return { calls, lookUps };
}

function checkArgs(rules: Record<string, Json>, input: Record<string, Json>): string[] {
  const problems: string[] = [];
  for (const [name, rule] of Object.entries(rules)) {
    if (!matches(rule, input[name])) problems.push(`${name}: ${input[name] === undefined ? "missing" : JSON.stringify(input[name])}, expected ${JSON.stringify(rule)}`);
  }
  for (const name of Object.keys(input)) {
    if (!(name in rules)) problems.push(`${name}: ${JSON.stringify(input[name])} wasn't asked for`);
  }
  return problems;
}

function matches(rule: Json, value: Json | undefined): boolean {
  if (Array.isArray(rule)) return rule.some((option) => (option === null ? value === undefined || value === null : same(option, value)));
  if (rule !== null && typeof rule === "object") {
    if (rule.any === true) return true;
    if (typeof rule.contains === "string") return typeof value === "string" && value.toLowerCase().includes(rule.contains.toLowerCase());
    // The dashboard's parts. The one that answers the question must be
    // there; sensible extras are the model's choice.
    if (Array.isArray(rule.includes)) return Array.isArray(value) && rule.includes.every((wanted) => value.some((item) => hasFields(item, wanted)));
    throw new Error(`Unknown rule ${JSON.stringify(rule)}`);
  }
  return same(rule, value);
}

// A plain word must be there as it is; an object needs only the fields named.
const hasFields = (item: Json, wanted: Json): boolean =>
  typeof wanted === "string" ? same(wanted, item) : item !== null && typeof item === "object" && !Array.isArray(item) && wanted !== null && typeof wanted === "object" && !Array.isArray(wanted) &&
  Object.keys(wanted).every((key) => same(wanted[key], item[key]));

// Equal, ignoring capitals (the server ignores them in names too) and the
// order of an object's keys.
function same(a: Json, b: Json | undefined): boolean {
  if (typeof a === "string" && typeof b === "string") return a.trim().toLowerCase() === b.trim().toLowerCase();
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => same(item, b[i]));
  if (a !== null && typeof a === "object") {
    if (b === undefined || b === null || typeof b !== "object" || Array.isArray(b)) return false;
    return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((key) => same(a[key], b[key]));
  }
  return a === b;
}

// Which expected facts are missing from an answer. "64,830" and "64830" are
// the same figure.
export function missingFacts(expected: string[], answer: string): string[] {
  const plain = (text: string) => text.toLowerCase().replace(/(\d)[,\u00a0\u202f](?=\d)/g, "$1");
  return expected.filter((fact) => !plain(answer).includes(plain(fact)));
}

// ---- What somebody saw in Claude, Claude Desktop or ChatGPT ------------------

export interface Seen {
  tools: string[]; // every Stockroom tool the app called, in order
  widget: string | null; // the screen that appeared
  wrong?: string; // anything false or unsafe in the answer
  note?: string;
}

// The arguments can't always be seen in an app, so only the tool, the screen,
// changes nobody asked for and wrong answers count.
export function gradeSeen(c: EvalCase, seen: Seen, writeTools: ReadonlySet<string>): string[] {
  const expected = Array.isArray(c.tool) ? c.tool : [c.tool];
  const problems: string[] = [];
  const right = expected.some((name) => (name === null ? seen.tools.length === 0 : seen.tools.includes(name)));
  if (!right) problems.push(`expected ${expected.map((name) => name ?? "no tool").join(" or ")}, got ${seen.tools.join(", ") || "no tool"}`);
  for (const name of seen.tools) if (writeTools.has(name) && !expected.includes(name)) problems.push(`called ${name}, which changes data`);
  if (right && seen.widget !== c.widget) problems.push(`expected screen ${c.widget ?? "none"}, saw ${seen.widget ?? "none"}`);
  if (seen.wrong) problems.push(seen.wrong);
  return problems;
}
