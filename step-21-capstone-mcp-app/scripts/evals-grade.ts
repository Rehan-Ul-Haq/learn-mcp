// The eval set's rules: what a case looks like, and how one answer is graded.
// No network and no files, so test/evals.test.ts can check the grading itself.
// A wrong grader gives confident, wrong numbers.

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
  today: string;
  pass: { at_least: number; always: string[] };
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

  // A second, harmless lookup beside the right tool is shown but not failed.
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
