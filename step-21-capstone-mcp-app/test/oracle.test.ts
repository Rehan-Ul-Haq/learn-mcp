// The oracle's own rules. The answers aren't here, and neither is the server.

import { describe, expect, it } from "vitest";
import oracle from "../verification/oracle.md?raw";
import { readCases, sameAnswer } from "../scripts/oracle-cases";

const row = (id: string, keep: string, answer: string, by = "Indus") => `| ${id} | ${keep} | List | ${by} | Question? | none | A1 | ${answer} | SQL |`;

describe("reading oracle.md", () => {
  it("takes the kept cases, and skips the others", () => {
    const cases = readCases([row("O1", "yes", "12.50"), row("O2", "no", ""), row("X1", "yes", "12.51")].join("\n"), ["O1", "O2", "X1"]);
    expect(cases.map((c) => [c.id, c.user, c.expected])).toEqual([["O1", "indus", "12.50"], ["X1", "indus", "12.51"]]);
  });

  it.each([
    ["a kept case without an answer", row("O1", "yes", ""), "has no answer"],
    ["a case nobody decided on", row("O1", "", "3"), "write yes or no"],
    ["a company that isn't a test company", row("O1", "yes", "3", "Acme"), "not Indus or Margalla"],
    ["a question no tool is known for", row("O9", "yes", "3"), "which tool"],
    ["the same case twice", `${row("O1", "yes", "3")}\n${row("O1", "yes", "4")}`, "twice"],
    ["no case that is meant to fail", row("O1", "yes", "3"), "meant to fail"],
  ])("stops at %s", (_what, text, message) => {
    expect(() => readCases(text, ["O1", "X1"])).toThrow(message);
  });

  it("has a table with every case written the way the script reads it", () => {
    const rows = oracle.split("\n").filter((line) => /^\| [OX]\d+ \|/.test(line));
    expect(rows.length).toBeGreaterThan(10);
    for (const line of rows) expect(line.split("|"), line).toHaveLength(11);
  });
});

describe("the match rule", () => {
  const same = (expected: string, actual: string, kind = "List") => sameAnswer({ kind, expected }, actual);
  it("wants figures exact, and forgives capitals and spaces only", () => {
    expect(same("284311.00", "284311.00")).toBe(true);
    expect(same("284311.01", "284311.00")).toBe(false);
    expect(same("none", "None")).toBe(true);
    expect(same("none", "0.00")).toBe(false);
  });
  it("lets a list come in any order, but not a ranking, and misses nothing", () => {
    expect(same("A 1; B 2", "B 2; A 1")).toBe(true);
    expect(same("A 1; B 2", "B 2; A 1", "Top N")).toBe(false);
    expect(same("A 1; B 2", "A 1")).toBe(false);
    expect(same("A 1", "A 1; B 2")).toBe(false);
  });
});
