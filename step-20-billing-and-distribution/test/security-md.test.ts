// Step 16, instruction 7: SECURITY.md is the contract, and this test keeps it
// honest. Every risk in the ranked table has a status, every fixed risk names
// the test that proves it, and every test file the document names exists. A
// risk can't quietly stay "planned", and a renamed or deleted test can't leave
// the document pointing at nothing.

import { describe, expect, it } from "vitest";

const DOCS = import.meta.glob("../SECURITY.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const SECURITY = DOCS["../SECURITY.md"];
// Every test file in the step, by its path from the step folder.
const TEST_FILES = new Set(
  [
    ...Object.keys(import.meta.glob(["./**/*.ts", "../tests/**/*.ts"])).map((path) => path.replace(/^\.\.\//, "").replace(/^\.\//, "test/")),
    // Vite's glob leaves out the file doing the globbing: this one.
    "test/security-md.test.ts",
  ],
);

const RISKS = Array.from({ length: 20 }, (_, i) => `R${i + 1}`);
// The table's columns: ID, Risk, Attacker, Door, I, L, Score, Today, Fix in, Test, Status.
const rows = SECURITY.split("\n")
  .filter((line) => /^\| R\d+ \|/.test(line))
  .map((line) => line.split(" | ").map((cell) => cell.replace(/^\| /, "").replace(/ \|$/, "")));

describe("SECURITY.md", () => {
  it("lists each of R1 to R20 exactly once in the ranked table", () => {
    expect(rows.map((cells) => cells[0]).sort()).toEqual([...RISKS].sort());
  });

  it("gives every risk a status, and none is still planned", () => {
    for (const cells of rows) {
      const status = cells.at(-1) ?? "";
      expect({ risk: cells[0], status }).toEqual({ risk: cells[0], status: expect.stringMatching(/fixed|accepted/) });
      expect(status, cells[0]).not.toMatch(/planned/);
    }
  });

  it("names, for every fixed risk, at least one test file that proves it", () => {
    for (const cells of rows) {
      const status = cells.at(-1) ?? "";
      if (!/fixed/.test(status)) continue;
      const tests = [...(cells.at(-2) ?? "").matchAll(/\((tests?\/[\w/.-]+\.ts)\)/g)].map((m) => m[1]);
      expect(tests.length, `${cells[0]} names no test file`).toBeGreaterThan(0);
    }
  });

  it("points only at test files that exist", () => {
    const named = new Set([...SECURITY.matchAll(/\((tests?\/[\w/.-]+\.test\.ts)(?:#L\d+)?\)/g)].map((m) => m[1]));
    expect(named.size).toBeGreaterThan(10);
    const missing = [...named].filter((path) => !TEST_FILES.has(path));
    expect(missing).toEqual([]);
  });
});
