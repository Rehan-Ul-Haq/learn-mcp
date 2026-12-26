// Builds staging and production, once each, and checks that they are apart.
//
//   npm run build:environments                  both, and compares them
//   npm run build:environments -- --allow-missing   before the IDs exist
//
// Step 19 has no staging, so its npm script passes --allow-missing=staging:
// staging may still have placeholders, production may not.
//
// Each build is kept in .cloudflare/builds/<environment>/. CI deploys exactly
// those folders with `cf deploy --prebuilt`, so what was checked is what runs.
//
// It reads each build's worker.config.json, the settings Cloudflare will get,
// and fails if:
//   - staging and production share a Worker, database, namespace, queue,
//     Workflow or address, or one of them has another step's name;
//   - a queue has no consumer here, or the names aren't the ones the code uses;
//   - an ID is still a placeholder;
//   - a secret is in the build.

import { spawnSync } from "node:child_process";
import { cpSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { namesFor } from "../src/names.ts";
import { findSecrets } from "./check-secrets.ts";
import { DEPLOYED, type Deployed, readEnvironment } from "./environment.ts";

const STEP = join(import.meta.dirname, "..");
const OUTPUT = join(STEP, ".cloudflare", "output");
const WORKER_CONFIG = join("v1", "workers", "default", "worker.config.json");
const allowMissing = (name: Deployed) => process.argv.includes("--allow-missing") || process.argv.includes(`--allow-missing=${name}`);
const problems: string[] = [];

interface WorkerConfig {
  name: string;
  domains?: unknown[];
  workersDev?: boolean;
  previewUrls?: boolean;
  env: Record<string, { type: string; [key: string]: unknown }>;
  triggers: { type: string; name?: string; deadLetterQueue?: string }[];
  exports: Record<string, { type: string; name?: string }>;
}

function build(name: Deployed): WorkerConfig {
  const folder = join(STEP, ".cloudflare", "builds", name);
  const { status, stdout, stderr } = spawnSync(process.execPath, ["node_modules/cf/bin/cf", "build", "--mode", name], { cwd: STEP, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  if (status !== 0) console.error(stdout, stderr);
  if (status !== 0) throw new Error(`The ${name} build failed.`);
  const { buildContext } = JSON.parse(readFileSync(join(OUTPUT, "v1", "config.json"), "utf8")) as { buildContext: { mode: string } };
  if (buildContext.mode !== name) throw new Error(`The build says it is for ${buildContext.mode}, not ${name}.`);
  rmSync(folder, { recursive: true, force: true });
  cpSync(OUTPUT, folder, { recursive: true });

  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  problems.push(
    ...findSecrets(files.map((entry) => ({ name: `${name} build, ${entry.name}`, text: readFileSync(join(entry.parentPath, entry.name), "latin1") }))),
  );
  return JSON.parse(readFileSync(join(folder, WORKER_CONFIG), "utf8")) as WorkerConfig;
}

// Everything that belongs to one environment only: "what it is" to its value.
function belongings(name: Deployed, config: WorkerConfig): Map<string, string> {
  const own = new Map<string, string>([["Worker", config.name]]);
  for (const [binding, { type, ...settings }] of Object.entries(config.env)) {
    if (type === "text" && !["BETTER_AUTH_URL", "MCP_RESOURCE_URL", "WORKER_NAME"].includes(binding)) continue; // the same everywhere
    for (const key of ["id", "name", "worker", "value"]) {
      if (typeof settings[key] === "string") own.set(`${binding} ${key}`, settings[key]);
    }
  }
  config.triggers.forEach((trigger, i) => {
    if (trigger.name) own.set(`queue consumer ${i}`, trigger.name);
    if (trigger.deadLetterQueue) own.set(`dead letters of consumer ${i}`, trigger.deadLetterQueue);
  });
  for (const [entry, settings] of Object.entries(config.exports)) if (settings.name) own.set(`export ${entry}`, settings.name);

  const { worker, domain, origin } = readEnvironment(name);
  const expect = (what: string, actual: unknown, wanted: unknown) => {
    if (JSON.stringify(actual) !== JSON.stringify(wanted)) problems.push(`${name}: ${what} is ${JSON.stringify(actual)}, not ${JSON.stringify(wanted)}`);
  };
  const names = namesFor(worker);
  expect("the Worker's name", config.name, worker);
  expect("WORKER_NAME", own.get("WORKER_NAME value"), worker);
  expect("its own address", own.get("BETTER_AUTH_URL value"), origin);
  expect("the address tokens are for", own.get("MCP_RESOURCE_URL value"), `${origin}/mcp`);
  expect("its Durable Object's Worker", own.get("USER_STATE worker"), worker);
  expect("its Workflow's Worker", own.get("SALES_REPORT worker"), worker);
  expect("the workers.dev address", config.workersDev, domain === null);
  expect("the queue imports go to", own.get("ORDER_IMPORTS name"), names.importQueue);
  expect("the queue events go to", own.get("EVENT_QUEUE name"), names.eventQueue);
  expect("its Workflow's name", own.get("SALES_REPORT name"), names.salesReportWorkflow);
  expect("the Workflow it declares", own.get("export SalesReportWorkflow"), names.salesReportWorkflow);
  expect("preview addresses", config.previewUrls, false);
  expect("the queues it consumes", config.triggers.flatMap((t) => (t.type === "queue" ? [t.name] : [])).sort(), [names.importQueue, names.importDeadLetters, names.eventQueue, names.eventDeadLetters].sort());
  for (const [what, value] of own) {
    if (/^REPLACE_WITH/.test(value)) {
      if (allowMissing(name)) console.log(`· ${name}: ${what} is not created yet`);
      else problems.push(`${name}: ${what} is still a placeholder`);
    }
    // A name from this bootcamp must start with this Worker's name.
    if (value.startsWith("learn-mcp-") && value !== worker && !value.startsWith(`${worker}-`)) problems.push(`${name}: ${what} is ${value}, which isn't its own`);
  }
  return own;
}

function main(): void {
  const [staging, production] = DEPLOYED.map((name) => belongings(name, build(name)));
  if (staging.size < 15 || staging.size !== production.size) problems.push(`expected the same resources in both, found ${staging.size} and ${production.size}`);
  const theirs = new Map([...production].map(([what, value]) => [value, what]));
  for (const [what, value] of staging) {
    if (theirs.has(value)) problems.push(`staging's ${what} is also production's ${theirs.get(value)}: ${value}`);
  }

  for (const problem of problems) console.error(`✗ ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`✓ Staging and production are apart: ${staging.size} names, IDs and addresses each, none shared, and no secret in either build.`);
}

main();
