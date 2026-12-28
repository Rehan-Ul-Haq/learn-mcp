// The environments in cloudflare.config.ts are apart.
//
// TypeScript can't see a mistake here, and neither can Cloudflare: the Worker
// deploys, and then staging writes to production's database.
// scripts/check-environments.ts makes the same comparison on the real builds.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import configSource from "../cloudflare.config.ts?raw";
import packageSource from "../package.json?raw";
import { DEPLOYED, originOf, parseEnvironment } from "../scripts/environment";
import authOptions from "../src/auth/options.ts?raw";
import { READ_LIMIT, WRITE_LIMIT } from "../src/security/rate-limit";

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
    const values = [staging, production].flatMap((e) => [e.worker, e.origin, e.authDb, e.hyperdrive, e.readLimiter, e.writeLimiter]);
    expect(values).toHaveLength(12);
    expect(new Set(values).size).toBe(values.length);
  });

  it("are named only in the switch, so nothing below it can belong to one of them by mistake", () => {
    // The account is the one ID both share.
    const below = config.slice(config.indexOf("export default defineConfig(")).replace(/accountId: "[0-9a-f]{32}"/, "");
    expect(below.length).toBeGreaterThan(1000);
    expect(below).not.toMatch(/learn-mcp-|workers\.dev|"[0-9a-f]{32}"|"[0-9a-f]{8}-/);
  });

  it("move to their custom domain, once they have one", () => {
    expect(originOf("w", null)).toBe("https://w.mmrhaq.workers.dev");
    expect(originOf("w", "mcp.example.com")).toBe("https://mcp.example.com");
    const withDomain = configSource.replace("const domain = null;", 'const domain = "mcp.example.com";'); // production's, the first
    expect(parseEnvironment(withDomain, "production").origin).toBe("https://mcp.example.com");
    expect(parseEnvironment(withDomain, "staging").origin).toBe(staging.origin);
  });

  it("can have email on or off, each with its own sender", () => {
    const on = configSource.replace("reminderFrom: null,", 'reminderFrom: "reminders@example.com",'); // production's, the first
    expect(parseEnvironment(on, "production").reminderFrom).toBe("reminders@example.com");
    expect(parseEnvironment(on, "staging").reminderFrom).toBeNull();
  });

  // SECURITY.md, R9. With a sender address, a reminder would go to whatever address
  // somebody signed up with. First make sign-up prove it belongs to them.
  it("send no email while sign-up doesn't check who owns an address", () => {
    if (!/requireEmailVerification:\s*true/.test(authOptions)) expect([staging.reminderFrom, production.reminderFrom]).toEqual([null, null]);
  });

  it("limit calls at the numbers the messages give", () => {
    const limits = Object.fromEntries([...config.matchAll(/(READ|WRITE)_LIMITER: .*limit: (\d+), period: 60/g)].map(([, kind, limit]) => [kind, Number(limit)]));
    expect(limits).toEqual({ READ: READ_LIMIT, WRITE: WRITE_LIMIT });
  });

  it("import only types from src/, or `cf dev` won't start", () => {
    const imports = config.match(/^import .*"\.\/.*$/gm) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    // The entry point is only a reference (type: "cf-worker"), not a real import.
    for (const line of imports) expect(line).toMatch(/^import type |with \{ type: "cf-worker" \}/);
  });

  it("stop at a mode nobody planned", () => {
    expect(config).toMatch(/default:\s*throw new Error\(/);
  });
});

describe("deploying", () => {
  it("always names its environment, never creates resources, and means staging unless told otherwise", () => {
    expect(scripts.deploy).toBe("npm run deploy:staging");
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
