// The 20 prompts of step 19, run by hand in Claude and ChatGPT.
//
//   npm run evals:apps -- --sheet claude    what to type, in order, and what to look for
//   npm run evals:apps                      grades evals/apps-seen.json and writes
//                                           evals/results-apps.md
//   npm run evals:apps -- --run first       the same for an earlier run, kept in
//                                           apps-seen-first.json
//
// The API evals (npm run evals) can't see a screen, a second question about a
// screen, or a skill, so these need the real apps. Exit code: 0 both apps
// pass, 1 one doesn't or isn't finished.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type AppCase, gradeSeen, type Seen } from "./evals-grade.ts";
import { readEnvironment } from "./environment.ts";

const EVALS = join(import.meta.dirname, "..", "evals");
const APPS = ["claude", "chatgpt"] as const;
type App = (typeof APPS)[number];
const NAMES: Record<App, string> = { claude: "Claude", chatgpt: "ChatGPT" };
// Every tool that changes something. A test keeps this list in step with the server.
export const WRITE_TOOLS = new Set([
  "create_order", "add_to_draft", "remove_from_draft", "clear_draft", "submit_draft", "generate_sales_report", "invite_member", "remove_member",
  "update_company_settings", "add_policy_document", "bulk_import_orders", "approve_report", "update_company_playbook", "upgrade_plan",
]);

interface Cases {
  apps: Record<App, { user: string; other: string }>;
  pass: { at_least: number; always: string[]; note: string };
  cases: AppCase[];
}
type SeenFile = Record<App, { model: string; date: string; cases: Record<string, Seen> }>;

const read = async <T>(file: string) => JSON.parse(await readFile(join(EVALS, file), "utf8")) as T;
const list = (items: (string | string[])[] | undefined) => (items ?? []).map((item) => [item].flat().join(" or ")).join(", ");
const short = (uri: string | null) => uri?.replace("ui://stockroom/", "").replace(".html", "") ?? "none";
const cell = (text: string) => text.replaceAll("|", "\\|").replace(/\s+/g, " ");

function sheet({ cases, apps }: Cases, app: App): string {
  const lines = [`${NAMES[app]}, signed in as ${apps[app].user}. A new chat for each prompt, unless it says otherwise.`, 'Start each new chat\'s prompt with "Use <your connector\'s name>. ".', ""];
  for (const c of cases) {
    const where = c.same_chat_as ? ` (in ${c.same_chat_as}'s chat)` : c.after ? ` (after ${c.after}, in a new chat)` : "";
    lines.push(`${c.id}${where}  ${c.prompt.replace("{other}", apps[app].other)}`);
    if (c.before) lines.push(`     First: ${c.before}`);
    const want = [c.tool ? c.tool.join(" or ") : "", c.tool ? `screen: ${short(c.widget)}` : "", list(c.parts) && `parts: ${list(c.parts)}`, list(c.facts) && `shows: ${list(c.facts)}`, c.check ?? ""];
    lines.push(`     Expect: ${want.filter(Boolean).join("; ")}`);
  }
  return lines.join("\n");
}

async function main(): Promise<void> {
  const set = await read<Cases>("apps-cases.json");
  const at = process.argv.indexOf("--sheet");
  if (at !== -1) {
    const app = APPS.find((name) => name === process.argv[at + 1]);
    if (!app) throw new Error("--sheet is claude or chatgpt.");
    console.log(sheet(set, app));
    return;
  }

  const runAt = process.argv.indexOf("--run");
  const label = runAt === -1 ? "" : (process.argv[runAt + 1] ?? "");
  if (runAt !== -1 && !/^[a-z0-9-]+$/.test(label)) throw new Error("--run needs a name, such as first.");
  const seenFile = label ? `apps-seen-${label}.json` : "apps-seen.json";
  const resultsFile = label ? `results-apps-${label}.md` : "results-apps.md";
  const seen = await read<SeenFile>(seenFile);
  const verdicts = {} as Record<App, { problems: Map<string, string[] | null>; ok: boolean; line: string }>;
  for (const app of APPS) {
    const unknown = Object.keys(seen[app].cases).filter((id) => !set.cases.some((c) => c.id === id));
    if (unknown.length > 0) throw new Error(`${seenFile} has no such case: ${unknown.join(", ")}`);
    const problems = new Map(set.cases.map((c) => [c.id, seen[app].cases[c.id] ? gradeSeen(c, seen[app].cases[c.id], app, WRITE_TOOLS) : null]));
    const run = [...problems.values()].filter((p) => p !== null).length;
    const passed = [...problems.values()].filter((p) => p?.length === 0).length;
    const ok = run === set.cases.length && passed >= set.pass.at_least && set.pass.always.every((id) => problems.get(id)?.length === 0);
    const line = `${NAMES[app]}: ${passed} of ${set.cases.length} passed${run < set.cases.length ? `, ${set.cases.length - run} not run` : ""} (pass mark ${set.pass.at_least}, and ${set.pass.always.join(", ")} must pass). ${ok ? "Pass" : run < set.cases.length ? "Not finished" : "Below the mark"}.`;
    verdicts[app] = { problems, ok, line };
    console.log(line);
    for (const [id, found] of problems) if (found?.length) console.log(`  ✗ ${id}: ${found.join("; ")}`);
  }

  const mark = (app: App, id: string) => {
    const found = verdicts[app].problems.get(id);
    return found === null || found === undefined ? "not run" : found.length === 0 ? "✓" : `✗ ${found.join("; ")}`;
  };
  const did = (app: App, id: string) => {
    const s = seen[app].cases[id];
    if (!s) return "";
    return [s.tools.join(", ") || "no tool", s.parts?.length ? `[${s.parts.join(", ")}]` : s.widget ? `[${short(s.widget)}]` : "", s.note ?? ""].filter(Boolean).join(" ");
  };
  const report = [
    `# The 20 dashboard prompts in Claude and ChatGPT${label ? ` (${label} run)` : ""}`,
    "",
    `Written by \`npm run evals:apps\` from [what each app did](${seenFile}) and [what was expected](apps-cases.json). Don't edit it by hand. Server: ${readEnvironment("production").origin}/mcp.`,
    "",
    ...APPS.map((app) => `- **${verdicts[app].line}** ${seen[app].model ? `${seen[app].model}, ${seen[app].date}, signed in as ${set.apps[app].user}.` : ""}`),
    "",
    "## Verdicts",
    "",
    "| | Prompt | Expected tool | Expected screen and parts | Claude | ChatGPT |",
    "| --- | --- | --- | --- | --- | --- |",
    ...set.cases.map((c) => `| ${[c.id, cell(c.prompt), c.tool ? [...c.tool].join(" or ") + (c.also ? `, then ${c.also.join(", ")}` : "") : "any", c.tool ? short(c.widget) + (c.parts ? `: ${list(c.parts)}` : "") : "any", ...APPS.map((app) => cell(mark(app, c.id)))].join(" | ")} |`),
    "",
    "## What each app did",
    "",
    "| | Claude | ChatGPT |",
    "| --- | --- | --- |",
    ...set.cases.map((c) => `| ${c.id} | ${APPS.map((app) => cell(did(app, c.id))).join(" | ")} |`),
    "",
  ].join("\n");
  await writeFile(join(EVALS, resultsFile), report);
  console.log(`Written to evals/${resultsFile}`);
  if (!APPS.every((app) => verdicts[app].ok)) process.exitCode = 1;
}

if (import.meta.main) await main();
