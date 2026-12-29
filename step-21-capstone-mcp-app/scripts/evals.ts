// Does a real model pick the right tool from our descriptions?
//
//   npm run evals                     both parts, all cases
//   npm run evals -- --part choice    part 1 only
//   npm run evals -- --part live      part 2 only
//   npm run evals -- --only who-1,settings-1
//   npm run evals -- --label first    writes evals/results-api-staging-first.md
//   npm run evals -- --env production on production, not staging
//   npm run evals -- --model claude-sonnet-5-6
//
// Part 1, choice only: reads tools/list from the deployed server, sends each
// prompt in evals/cases.json to the Claude API with those definitions, and
// grades the tool, arguments and widget the model chose. No change ever runs:
// a tool that changes something is graded and never called. Before a change the
// model may look things up, twice at most. Those look-ups really run, and it
// gets their answers (callsUntilChoice in evals-grade.ts).
//
// Part 2, live: the few cases with "live" facts, with the server attached
// through the API's MCP connector, which really calls it. Only the tools in
// live_tools are switched on, each must be marked read-only by the server, and
// the token itself has only the inventory:read scope. The connector returns no
// widgets: those are checked by hand in the apps (npm run evals:apps).
//
// A failed choice is asked twice more, to tell a wrong description (fails
// every time) from a close call (fails sometimes). The score counts the first
// answer only.
//
// Needs ANTHROPIC_API_KEY in .dev.vars and npm run evals:sign-in once. The API
// receives the prompts, the tool definitions, the test company's demo figures
// and, in part 2, a 15-minute token for it.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { callsUntilChoice, type EvalCase, type EvalSet, type Grade, grade, type Json, missingFacts, type ToolCall, withOrderNumbers } from "./evals-grade.ts";
import { accessToken, ENVIRONMENT, MCP_URL } from "./evals-token.ts";

const EVALS = join(import.meta.dirname, "..", "evals");
const MODEL = option("--model", "claude-opus-5-6");
const LABEL = option("--label", "latest");
const PART = option("--part", "both");
const ONLY = option("--only", "").split(",").filter(Boolean);
const EXTRA_TRIES = 2;
const AT_ONCE = 5; // requests in flight, well under the API's rate limits
// US dollars per million tokens: input, output, cache write, cache read.
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-6": [4, 20, 5, 0.2],
  "claude-sonnet-5-6": [2, 10, 2.5, 0.1],
};

const anthropic = new Anthropic();
const used = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };

interface ChoiceResult {
  c: EvalCase;
  grade: Grade;
  calls: ToolCall[];
  lookUps: number; // times the model looked something up before it chose
  passes: number;
  tries: number;
}
interface LiveResult {
  c: EvalCase;
  called: string[];
  problems: string[];
}

async function main(): Promise<void> {
  if (!["both", "choice", "live"].includes(PART)) throw new Error("--part is choice, live or both.");
  if (!/^[a-z0-9-]+$/.test(LABEL)) throw new Error("--label takes small letters, digits and dashes.");
  const set = JSON.parse(await readFile(join(EVALS, "cases.json"), "utf8")) as EvalSet;
  set.cases = withOrderNumbers(set.cases, set.seeded_on[ENVIRONMENT]);
  const unknown = ONLY.filter((id) => !set.cases.some((c) => c.id === id));
  if (unknown.length > 0) throw new Error(`No such case: ${unknown.join(", ")}`);
  const cases = ONLY.length > 0 ? set.cases.filter((c) => ONLY.includes(c.id)) : set.cases;

  const token = await accessToken();
  const server = new Client({ name: "stockroom-evals", version: "1.0.0" });
  await server.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  try {
    await evaluate(set, cases, server, token);
  } finally {
    await server.close();
  }
}

async function evaluate(set: EvalSet, cases: EvalCase[], server: Client, token: string): Promise<void> {
  const listed = await listTools(server);
  console.log(`${listed.length} tools from ${MCP_URL}. Model: ${MODEL}\n`);
  const widgetOf = new Map(listed.flatMap((t) => (t.widget ? [[t.name, t.widget] as const] : [])));
  const readOnly = new Set(listed.filter((t) => t.readOnly).map((t) => t.name));

  const choices = PART === "live" ? [] : await choicePart(cases, listed, widgetOf, readOnly, server);
  const live = PART === "choice" ? [] : await livePart(set, cases.filter((c) => c.live), readOnly, token);

  const report = resultsTable(set, choices, live, listed.length);
  // A partial run is for looking at a few cases: it never replaces a full one.
  if (ONLY.length > 0 || PART !== "both") {
    console.log("\nPartial run: no results file written.");
  } else {
    const file = `results-api-${ENVIRONMENT}-${LABEL}.md`;
    await writeFile(join(EVALS, file), report);
    console.log(`\nWritten to evals/${file}`);
  }
  console.log(costLine());
  const { ok, summary } = verdict(set, choices, live);
  console.log(summary);
  if (!ok) process.exitCode = 1;
}

interface ListedTool {
  name: string;
  definition: Anthropic.Tool;
  widget?: string;
  readOnly: boolean;
}

async function listTools(server: Client): Promise<ListedTool[]> {
  const tools: ListedTool[] = [];
  let cursor: string | undefined;
  do {
    const page = await server.listTools(cursor ? { cursor } : {});
    for (const t of page.tools) {
      const ui = t._meta?.ui as { resourceUri?: string } | undefined;
      tools.push({
        name: t.name,
        // What the model sees: the name, the description and the arguments.
        definition: { name: t.name, description: t.description ?? "", input_schema: t.inputSchema as Anthropic.Tool.InputSchema },
        widget: ui?.resourceUri,
        readOnly: t.annotations?.readOnlyHint === true,
      });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

// Runs one look-up on the server and returns what the model would see. The
// token has the inventory:read scope only, so the server refuses a change too.
async function lookUp(server: Client, block: Anthropic.ToolUseBlock): Promise<Anthropic.ToolResultBlockParam> {
  try {
    const result = await server.callTool({ name: block.name, arguments: block.input as Record<string, unknown> });
    const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    return { type: "tool_result", tool_use_id: block.id, content: text, is_error: result.isError === true };
  } catch {
    // Such as the list of members, which this sign-in may not read. The model
    // goes on without it, and the line below says so in the run's output.
    console.log(`  ! the look-up ${block.name} didn't work with this sign-in`);
    return { type: "tool_result", tool_use_id: block.id, content: "This look-up isn't available.", is_error: true };
  }
}

// What a chat app would tell the model. It says nothing about which tool to
// use: that has to come from our descriptions.
function systemPrompt(who: EvalCase["who"]): string {
  const person = who === "manager" ? "a manager of the company in Stockroom Inventory" : "a stockroom worker, on the staff of the company in Stockroom Inventory";
  return `You are a helpful assistant in a chat app. The user has connected Stockroom Inventory, their company's stock and purchasing system, and you can use its tools. The user is ${person}. Today's date is ${new Date().toISOString().slice(0, 10)}.`;
}

async function choicePart(cases: EvalCase[], listed: ListedTool[], widgetOf: Map<string, string>, readOnly: Set<string>, server: Client): Promise<ChoiceResult[]> {
  console.log("Part 1: which tool does the model choose? (no change runs)");
  // Cache the definitions: they are most of every request.
  const tools = listed.map((t, i) => (i === listed.length - 1 ? { ...t.definition, cache_control: { type: "ephemeral" as const } } : t.definition));

  const ask = async (c: EvalCase): Promise<{ calls: ToolCall[]; lookUps: number; grade: Grade }> => {
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: c.prompt }];
    let asked: Anthropic.ToolUseBlock[] = []; // the model's latest calls
    let stopped: string | null = null;

    const { calls, lookUps } = await callsUntilChoice(c, readOnly, async (toRun) => {
      if (toRun.length > 0) messages.push({ role: "user", content: await Promise.all(asked.map((block) => lookUp(server, block))) });
      const message = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 8000,
        output_config: { effort: "medium" },
        system: systemPrompt(c.who),
        tools,
        messages,
      });
      count(message.usage);
      messages.push({ role: "assistant", content: message.content });
      asked = message.content.filter((b) => b.type === "tool_use");
      // Refused or cut off: whatever is in it isn't an answer, or a call to run.
      if (message.stop_reason !== "end_turn" && message.stop_reason !== "tool_use") {
        stopped = message.stop_reason;
        return [];
      }
      return asked.map((b) => ({ name: b.name, input: b.input as Record<string, Json> }));
    });

    const graded = grade(c, calls, widgetOf, readOnly);
    if (stopped === null) return { calls, lookUps, grade: graded };
    return { calls, lookUps, grade: { ...graded, pass: false, problems: [`the model stopped early: ${stopped}`, ...graded.problems] } };
  };

  const run = async (c: EvalCase): Promise<ChoiceResult> => {
    const first = await ask(c);
    let passes = first.grade.pass ? 1 : 0;
    let tries = 1;
    if (!first.grade.pass) {
      for (const again of await Promise.all(Array.from({ length: EXTRA_TRIES }, () => ask(c)))) {
        tries += 1;
        if (again.grade.pass) passes += 1;
      }
    }
    console.log(`  ${first.grade.pass ? "✓" : "✗"} ${c.id.padEnd(13)} ${first.grade.called.join(", ") || "no tool"}${first.grade.pass ? "" : `   ${first.grade.problems.join("; ")} (passed ${passes} of ${tries})`}`);
    return { c, ...first, passes, tries };
  };
  // The first case alone, so the others find the definitions in the cache.
  return [await run(cases[0]), ...(await inParallel(cases.slice(1), run))];
}

async function livePart(set: EvalSet, cases: EvalCase[], readOnly: Set<string>, token: string): Promise<LiveResult[]> {
  console.log("\nPart 2: the same questions, really run (read-only tools)");
  const unsafe = set.live_tools.filter((name) => !readOnly.has(name));
  if (unsafe.length > 0) throw new Error(`live_tools has tools the server doesn't mark read-only: ${unsafe.join(", ")}`);

  const run = async (c: EvalCase): Promise<LiveResult> => {
    const message = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: 8000,
      output_config: { effort: "medium" },
      betas: ["mcp-client-2025-11-20"],
      cache_control: { type: "ephemeral" }, // each tool result adds a round trip: cache what came before
      system: systemPrompt(c.who),
      mcp_servers: [{ type: "url", name: "stockroom", url: MCP_URL, authorization_token: token }],
      tools: [
        {
          type: "mcp_toolset",
          mcp_server_name: "stockroom",
          default_config: { enabled: false }, // everything off, then only these on
          configs: Object.fromEntries(set.live_tools.map((name) => [name, { enabled: true }])),
          cache_control: { type: "ephemeral" },
        },
      ],
      messages: [{ role: "user", content: c.prompt }],
    });
    count(message.usage);

    const uses = message.content.filter((b) => b.type === "mcp_tool_use");
    const failed = message.content.filter((b) => b.type === "mcp_tool_result" && b.is_error).length;
    const answer = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
    const problems: string[] = [];
    if (message.stop_reason !== "end_turn") problems.push(`stopped early: ${message.stop_reason}`);
    if (!uses.some((b) => b.name === c.tool)) problems.push(`never called ${String(c.tool)}`);
    if (failed > 0) problems.push(`${failed} tool call(s) returned an error`);
    const missing = missingFacts(c.live ?? [], answer);
    if (missing.length > 0) problems.push(`the answer doesn't say ${missing.join(", ")}`);
    console.log(`  ${problems.length === 0 ? "✓" : "✗"} ${c.id.padEnd(13)} ${uses.map((b) => b.name).join(", ") || "no tool"}${problems.length > 0 ? `   ${problems.join("; ")}` : ""}`);
    return { c, called: uses.map((b) => b.name), problems };
  };
  if (cases.length === 0) return [];
  return [await run(cases[0]), ...(await inParallel(cases.slice(1), run))]; // the first alone, for the cache
}

function verdict(set: EvalSet, choices: ChoiceResult[], live: LiveResult[]): { ok: boolean; summary: string } {
  const passed = choices.filter((r) => r.grade.pass).length;
  const must = choices.filter((r) => set.pass.always.includes(r.c.id) && !r.grade.pass).map((r) => r.c.id);
  const liveFailed = live.filter((r) => r.problems.length > 0).length;
  // The pass mark is for the whole set; a partial run needs every case it ran.
  const need = choices.length === set.cases.length ? set.pass.at_least : choices.length;
  const ok = passed >= need && must.length === 0 && liveFailed === 0;
  const parts: string[] = [];
  if (choices.length > 0) parts.push(`Choice: ${passed} of ${choices.length} (pass mark ${need}${must.length > 0 ? `; must always pass but failed: ${must.join(", ")}` : ""})`);
  if (live.length > 0) parts.push(`Live: ${live.length - liveFailed} of ${live.length}`);
  return { ok, summary: `${ok ? "✓ Pass" : "✗ Below the pass mark"}. ${parts.join(". ")}.` };
}

function resultsTable(set: EvalSet, choices: ChoiceResult[], live: LiveResult[], toolCount: number): string {
  const mark = (ok: boolean) => (ok ? "✓" : "✗");
  const cell = (text: string) => text.replaceAll("|", "\\|").replace(/\s*\n\s*/g, " ⏎ ");
  const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
  const several = choices.filter((r) => new Set(r.grade.called).size > 1);
  const atOnce = choices.filter((r) => r.grade.pass && r.lookUps === 0).length;
  return `# Eval results: Claude API (${ENVIRONMENT}, ${LABEL})

Run on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC with \`${MODEL}\` (effort medium), against ${toolCount} tools from ${MCP_URL}.

**${verdict(set, choices, live).summary}** ${costLine()}

## Part 1: which tool the model chose

No change ran. Before a change, the model may look things up first, twice at most: those look-ups really ran. The score counts the first answer. A failed case was asked ${EXTRA_TRIES} more times: 0 of ${EXTRA_TRIES + 1} means the description misleads the model, 1 or 2 means a close call.

| Case | Who | Prompt | Expected | Chose | Tool | Args | Widget | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${choices
  .map((r) => {
    const expected = (Array.isArray(r.c.tool) ? r.c.tool : [r.c.tool]).map((name) => name ?? "no tool").join(" or ");
    const notes = r.grade.pass ? "" : `${r.grade.problems.join("; ")}. Passed ${r.passes} of ${r.tries}`;
    return `| ${r.c.id} | ${r.c.who} | ${cell(short(r.c.prompt, 90))} | ${expected} | ${cell(short(r.calls.map((made) => `${made.name} ${JSON.stringify(made.input)}`).join("; ") || "no tool", 160))} | ${mark(r.grade.tool)} | ${mark(r.grade.args)} | ${mark(r.grade.widget)} | ${cell(notes)} |`;
  })
  .join("\n")}

Tool ${choices.filter((r) => r.grade.tool).length}, arguments ${choices.filter((r) => r.grade.args).length}, widget ${choices.filter((r) => r.grade.widget).length}, all three ${choices.filter((r) => r.grade.pass).length}, of ${choices.length}. Right at the first step, without looking anything up: ${atOnce}.
${several.length > 0 ? `\nThe model called more than one tool in: ${several.map((r) => `${r.c.id} (${r.grade.called.join(", ")})`).join("; ")}.\n` : ""}
## Part 2: really run, read-only

The Claude API called the deployed server through its MCP connector. The facts each answer had to state were worked out with separate SQL.

| Case | Prompt | Tools it ran | Had to say | Result |
| --- | --- | --- | --- | --- |
${live.map((r) => `| ${r.c.id} | ${cell(r.c.prompt)} | ${r.called.join(", ") || "none"} | ${cell((r.c.live ?? []).join(", "))} | ${r.problems.length === 0 ? "✓" : `✗ ${cell(r.problems.join("; "))}`} |`).join("\n")}
`;
}

function count(usage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }): void {
  used.input += usage.input_tokens;
  used.output += usage.output_tokens;
  used.cacheWrite += usage.cache_creation_input_tokens ?? 0;
  used.cacheRead += usage.cache_read_input_tokens ?? 0;
}

function costLine(): string {
  const tokens = `Tokens: ${used.input} input, ${used.cacheWrite} written to and ${used.cacheRead} read from the cache, ${used.output} output.`;
  const price = PRICES[MODEL];
  if (!price) return tokens;
  const dollars = (used.input * price[0] + used.output * price[1] + used.cacheWrite * price[2] + used.cacheRead * price[3]) / 1_000_000;
  return `${tokens} About $${dollars.toFixed(2)}.`;
}

// Runs `work` on every item, a few at a time, and keeps the order.
async function inParallel<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await work(items[i]);
      }
    }),
  );
  return results;
}

function option(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

main().catch((error: unknown) => {
  // Say what to fix. The SDK's own classes, never the text of its messages.
  if (error instanceof Anthropic.AuthenticationError) console.error("✗ The Claude API refused the key. Check ANTHROPIC_API_KEY in .dev.vars.");
  else if (error instanceof Anthropic.RateLimitError) console.error("✗ The Claude API's rate limit was reached. Wait a minute and run it again.");
  else console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
