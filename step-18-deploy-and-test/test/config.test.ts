// The names in cloudflare.config.ts and in the code agree (step 17, gap D).
//
// Every step copy renames them all. TypeScript can't see a mismatch, and
// neither can Cloudflare: the Worker deploys, and then messages arrive from a
// queue the code doesn't recognise, or an earlier step's Worker is named by
// mistake while it is being graded. So the files are read as text and compared.

import { describe, expect, it } from "vitest";
import configSource from "../cloudflare.config.ts?raw";
import packageSource from "../package.json?raw";
import serverSource from "../src/server.ts?raw";
import { EVENT_DEAD_LETTER_QUEUE, EVENT_QUEUE } from "../src/events/delivery";
import { DEAD_LETTER_QUEUE, IMPORT_QUEUE } from "../src/imports/consumer";
import { SALES_REPORT_WORKFLOW } from "../src/reports/params";

// The config without its comments, which may name earlier steps.
const config = configSource.replace(/^\s*\/\/.*$/gm, "");
const all = (pattern: RegExp) => [...config.matchAll(pattern)].map((match) => match[1]);
const WORKER = (JSON.parse(packageSource) as { name: string }).name;

describe("the Worker's name", () => {
  it("is the package's name, and the one the server gives to clients", () => {
    expect(WORKER).toMatch(/^learn-mcp-step-\d\d$/);
    expect(all(/worker: \{\s*name: "([^"]+)"/g)).toEqual([WORKER]);
    expect(/name: "(learn-mcp-[^"]+)"/.exec(serverSource)?.[1]).toBe(WORKER);
    expect(all(/LIVE_ORIGIN = "https:\/\/([^."]+)\./g)).toEqual([WORKER]);
  });

  it("is the Worker the Durable Object and Workflow bindings point at", () => {
    expect(all(/\bworker: "([^"]+)"/g)).toEqual([WORKER, WORKER]);
  });

  it("is in the name of everything the config names, so nothing is shared with another step", () => {
    const names = all(/"(learn-mcp-step-[^"]+)"/g);
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((name) => name !== WORKER && !name.startsWith(`${WORKER}-`))).toEqual([]);
  });
});

describe("queues and the Workflow", () => {
  it("consumes exactly the four queues the code knows", () => {
    expect(all(/triggers\.queue\(\{\s*name: "([^"]+)"/g).sort()).toEqual(
      [IMPORT_QUEUE, DEAD_LETTER_QUEUE, EVENT_QUEUE, EVENT_DEAD_LETTER_QUEUE].sort(),
    );
  });

  it("sends to the two main queues, and gives each its own dead-letter queue", () => {
    expect(all(/bindings\.queue<\w+>\(\{ name: "([^"]+)"/g).sort()).toEqual([IMPORT_QUEUE, EVENT_QUEUE].sort());
    expect(all(/deadLetterQueue: "([^"]+)"/g).sort()).toEqual([DEAD_LETTER_QUEUE, EVENT_DEAD_LETTER_QUEUE].sort());
  });

  it("names the Workflow the same in its binding, its export and the code", () => {
    expect(all(/bindings\.workflow\(\{\s*name: "([^"]+)"/g)).toEqual([SALES_REPORT_WORKFLOW]);
    expect(all(/exports\.workflow\(\{ name: "([^"]+)"/g)).toEqual([SALES_REPORT_WORKFLOW]);
  });
});
