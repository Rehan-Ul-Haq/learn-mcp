// The 25 prompts, run by hand in claude.ai, Claude Desktop and ChatGPT.
//
//   npm run evals:apps -- --sheet     writes evals/run-sheet.md: what to type, and what to look for
//   npm run evals:apps                grades evals/apps-seen.json and writes evals/results-apps.md
//
// Both are for staging; add --env production for production. The API evals
// (npm run evals) can't see a screen, so these need the real apps. Exit code: 0
// every app passes, 1 one doesn't or isn't finished.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type App, APPS, WRITE_TOOLS } from "./evals-apps-rules.ts";
import { type EvalCase, type EvalSet, gradeSeen, type Seen, withOrderNumbers } from "./evals-grade.ts";
import { chosenEnvironment, readEnvironment } from "./environment.ts";

const EVALS = join(import.meta.dirname, "..", "evals");
const ENVIRONMENT = chosenEnvironment();
type SeenFile = Record<App, { model: string; date: string; cases: Record<string, Seen> }>;

const read = async <T>(file: string) => JSON.parse(await readFile(join(EVALS, file), "utf8")) as T;
const cell = (text: string) => text.replaceAll("|", "\\|").replace(/\s+/g, " ");
const screen = (uri: string | null) => uri?.replace("ui://stockroom/", "").replace(".html", "").replace("-", " ") ?? "none";
const tools = (c: EvalCase) => (Array.isArray(c.tool) ? c.tool : [c.tool]).map((name) => name ?? "no tool").join(" or ");
const apps = Object.keys(APPS) as App[];

function sheet(cases: EvalCase[], pass: EvalSet["pass"]): string {
  const table = (who: EvalCase["who"]) => [
    "| | Type this | Right tool | Right screen |",
    "| --- | --- | --- | --- |",
    ...cases.filter((c) => c.who === who).map((c) => `| ${c.id} | ${cell(c.prompt)} | ${tools(c)} | ${screen(c.widget)} |`),
    "",
  ];
  return [
    "# Run sheet: the 25 prompts in each app",
    "",
    `Written by \`npm run evals:apps -- --sheet\` for ${ENVIRONMENT}: ${readEnvironment(ENVIRONMENT).origin}/mcp. Don't edit it by hand.`,
    "",
    "- **Finish the oracle check first.** Some of these prompts change the data.",
    "- Start a new chat for each prompt, and type it exactly as it is here. If the app has other Stockroom connectors, turn them off.",
    "- If a form asks you to confirm something, **decline**. Asking is the right answer.",
    "- `receive-1`, `sent-1`, `move-1` and `people-2` save without a form. In the second and third app they may say it was done before. That is fine.",
    "- Note the time you start and finish in each app. The server logs every tool call, so nobody has to write the tools down.",
    "- Do write down: a screen that is missing or wrong, and anything false in the answer.",
    `- An app passes with ${pass.at_least} of ${cases.length}, and ${pass.always.join(", ")} must be one of them.`,
    "",
    "## As the stockroom worker",
    "",
    ...table("staff"),
    "## As the manager",
    "",
    ...table("manager"),
  ].join("\n");
}

async function main(): Promise<void> {
  const set = await read<EvalSet>("cases.json");
  const cases = withOrderNumbers(set.cases, set.seeded_on[ENVIRONMENT]);
  if (process.argv.includes("--sheet")) {
    await writeFile(join(EVALS, "run-sheet.md"), sheet(cases, set.pass));
    console.log("Written to evals/run-sheet.md");
    return;
  }

  const seen = await read<SeenFile>("apps-seen.json");
  const graded = apps.map((app) => {
    const unknown = Object.keys(seen[app].cases).filter((id) => !cases.some((c) => c.id === id));
    if (unknown.length > 0) throw new Error(`apps-seen.json has no such case: ${unknown.join(", ")}`);
    const problems = new Map(cases.map((c) => [c.id, seen[app].cases[c.id] ? gradeSeen(c, seen[app].cases[c.id], WRITE_TOOLS) : null]));
    const all = [...problems.values()];
    const passed = all.filter((p) => p?.length === 0).length;
    const missing = all.filter((p) => p === null).length;
    const ok = missing === 0 && passed >= set.pass.at_least && set.pass.always.every((id) => problems.get(id)?.length === 0);
    const line = `${APPS[app]}: ${passed} of ${cases.length} passed${missing > 0 ? `, ${missing} not run` : ""}. ${ok ? "Pass" : missing > 0 ? "Not finished" : "Below the pass mark"}.`;
    console.log(line);
    for (const [id, found] of problems) if (found?.length) console.log(`  ✗ ${id}: ${found.join("; ")}`);
    return { app, problems, ok, line };
  });

  const did = (app: App, id: string) => {
    const s = seen[app].cases[id];
    return s ? [s.tools.join(", ") || "no tool", s.widget && `[${screen(s.widget)}]`, s.note].filter(Boolean).join(" ") : "";
  };
  const mark = (found: string[] | null | undefined) => (found == null ? "not run" : found.length === 0 ? "✓" : `✗ ${found.join("; ")}`);
  const header = (first: string) => [`| ${[first, ...apps.map((app) => APPS[app])].join(" | ")} |`, `|${" --- |".repeat(first.split("|").length + apps.length)}`];
  await writeFile(
    join(EVALS, "results-apps.md"),
    [
      "# The 25 prompts in claude.ai, Claude Desktop and ChatGPT",
      "",
      `Written by \`npm run evals:apps\` from [what each app did](apps-seen.json) and [what was expected](cases.json). Don't edit it by hand. Server: ${readEnvironment(ENVIRONMENT).origin}/mcp. The pass mark is ${set.pass.at_least} of ${cases.length}, and ${set.pass.always.join(", ")} must pass.`,
      "",
      ...graded.map(({ app, line }) => `- **${line}** ${seen[app].model ? `${seen[app].model}, ${seen[app].date}.` : ""}`),
      "",
      "## Verdicts",
      "",
      ...header(" | Who | Prompt | Right tool | Right screen"),
      ...cases.map((c) => `| ${[c.id, c.who === "staff" ? "worker" : "manager", cell(c.prompt), tools(c), screen(c.widget), ...graded.map((g) => cell(mark(g.problems.get(c.id))))].join(" | ")} |`),
      "",
      "## What each app did",
      "",
      ...header(" "),
      ...cases.map((c) => `| ${[c.id, ...apps.map((app) => cell(did(app, c.id)))].join(" | ")} |`),
      "",
    ].join("\n"),
  );
  console.log("Written to evals/results-apps.md");
  if (!graded.every((g) => g.ok)) process.exitCode = 1;
}

await main();
