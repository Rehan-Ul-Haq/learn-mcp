// The environments in cloudflare.config.ts are apart, and the running Worker
// recognises its own queues in each of them.
//
// TypeScript can't see a mistake here, and neither can Cloudflare: the Worker
// deploys, and then staging writes to production's database, or messages
// arrive from a queue the code doesn't know. scripts/check-environments.ts
// makes the same comparison on the real builds.

import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import configSource from "../cloudflare.config.ts?raw";
import packageSource from "../package.json?raw";
import { DEPLOYED, originOf, parseEnvironment } from "../scripts/environment";
import worker from "../src/index";
import { namesFor } from "../src/names";

const { name: STEP, scripts } = JSON.parse(packageSource) as { name: string; scripts: Record<string, string> };
const [staging, production] = DEPLOYED.map((name) => parseEnvironment(configSource, name));
// The config without its comments.
const config = configSource.replace(/^\s*\/\/.*$/gm, "");

describe("the environments", () => {
  it("are three Workers, named after this step", () => {
    expect(STEP).toMatch(/^learn-mcp-step-\d\d$/);
    expect(production.worker).toBe(STEP);
    expect(staging.worker).toBe(`${STEP}-staging`);
    // The tests run with dev's settings.
    expect(env.WORKER_NAME).toBe(`${STEP}-dev`);
  });

  it("share no name, address or ID", () => {
    const values = [staging, production].flatMap((e) => [e.worker, e.origin, e.authDb, e.settingsKv, e.hyperdrive, e.hyperdriveRetailer, ...Object.values(namesFor(e.worker))]);
    expect(values).toHaveLength(22);
    expect(new Set(values).size).toBe(values.length);
  });

  it("are named only in the switch, so nothing below it can belong to one of them by mistake", () => {
    // The account is the one ID both share.
    const below = config.slice(config.indexOf("export default defineConfig(")).replace(/accountId: "[0-9a-f]{32}"/, "");
    expect(below.length).toBeGreaterThan(1000);
    expect(below).not.toMatch(/learn-mcp-|workers\.dev|"[0-9a-f]{32}"|"[0-9a-f]{8}-/);
  });

  it("move to their custom domain, once they have one", () => {
    expect(originOf("w", null)).toBe("https://w.replace-with-subdomain.workers.dev");
    expect(originOf("w", "mcp.example.com")).toBe("https://mcp.example.com");
    const withDomain = configSource.replace("const domain = null;", 'const domain = "mcp.example.com";'); // production's, the first
    expect(parseEnvironment(withDomain, "production").origin).toBe("https://mcp.example.com");
    expect(parseEnvironment(withDomain, "staging").origin).toBe(staging.origin);
  });

  it("give their queues and Workflow the names the code works out", () => {
    // `importQueue: \`${environment.worker}-order-imports\`,` and so on.
    const written = [...config.matchAll(/^\s*(\w+): `\$\{environment\.worker\}(-[a-z-]+)`,$/gm)].map(([, key, end]) => [key, `w${end}`]);
    expect(Object.fromEntries(written.filter(([key]) => key !== "name"))).toEqual(namesFor("w")); // "name" is the D1 database's
  });

  it("import only types from src/, or `cf dev` won't start", () => {
    const imports = config.match(/^import .*"\.\/.*$/gm) ?? [];
    expect(imports.length).toBeGreaterThan(2);
    // The entry point is only a reference (type: "cf-worker"), not a real import.
    for (const line of imports) expect(line).toMatch(/^import type |with \{ type: "cf-worker" \}/);
  });

  it("stop at a mode nobody planned", () => {
    expect(config).toMatch(/default:\s*throw new Error\(/);
  });
});

describe("deploying", () => {
  it("always names its environment, never creates resources, and means production, because step 20 has no staging", () => {
    expect(scripts.deploy).toBe("npm run deploy:production");
    for (const name of DEPLOYED) expect(scripts[`deploy:${name}`]).toMatch(new RegExp(`cf deploy --mode ${name} --no-provision$`));
  });

  it("keeps the environments' files apart", () => {
    for (const [name, command] of Object.entries(scripts)) {
      const files = [...command.matchAll(/\.dev\.vars\.(staging|production)/g)].map((match) => match[1]);
      const wanted = DEPLOYED.filter((e) => name.endsWith(`:${e}`) && files.length > 0);
      expect(files, name).toEqual(wanted);
    }
  });
});

// A message the handler can't read is dropped with a log line by the handler
// that owns the queue, and sent back by the one for unknown queues. So what
// happens to it shows whether the queue was recognised. No database is used.
describe.each([["dev", `${STEP}-dev`], ["staging", staging.worker], ["production", production.worker]])("queues in %s", (_name, workerName) => {
  const testEnv = { ...env, WORKER_NAME: workerName } as Env;
  const deliver = async (queue: string) => {
    const batch = createMessageBatch(queue, [{ id: "m", timestamp: new Date(), attempts: 1, body: "not a message" }]);
    const ctx = createExecutionContext();
    await worker.queue(batch, testEnv);
    return getQueueResult(batch, ctx);
  };

  it("recognises its own four", async () => {
    const { importQueue, importDeadLetters, eventQueue, eventDeadLetters } = namesFor(workerName);
    for (const queue of [importQueue, importDeadLetters, eventQueue, eventDeadLetters]) {
      expect(await deliver(queue), queue).toMatchObject({ explicitAcks: ["m"], retryBatch: { retry: false } });
    }
  });

  it("doesn't take another environment's messages", async () => {
    for (const other of [`${STEP}-dev`, staging.worker, production.worker].filter((name) => name !== workerName)) {
      expect(await deliver(namesFor(other).importQueue)).toMatchObject({ explicitAcks: [], retryBatch: { retry: true } });
    }
  });
});
