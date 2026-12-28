/// <reference types="vite/client" />
// SECURITY.md promises a test for each risk. A renamed or deleted test would
// quietly break that promise, so this reads both and compares them.

import { describe, expect, it } from "vitest";
import security from "../SECURITY.md?raw";

const tests = Object.fromEntries(
  Object.entries(import.meta.glob(["./*.test.ts", "../tests/**/*.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>).map(([path, text]) => [
    path.replace(/^\.\.\//, "").replace(/^\.\//, "test/"),
    text,
  ]),
);
const rows = security.split("\n").filter((line) => /^\| R\d+ \|/.test(line));
// [test/a.test.ts](test/a.test.ts) › "one title", "another"
const cited = (row: string) =>
  [...row.matchAll(/\[(tests?\/[^\]]+)\]\(([^)]+)\) › ((?:"[^"]+"(?:, )?)+)/g)].flatMap(([, file, link, titles]) => {
    expect(link).toBe(file);
    return [...titles.matchAll(/"([^"]+)"/g)].map(([, title]) => ({ file, title }));
  });

describe("SECURITY.md", () => {
  it("numbers its risks without a gap", () => {
    expect(rows.length).toBeGreaterThan(15);
    expect(rows.map((row) => row.split("|")[1].trim())).toEqual(rows.map((_, i) => `R${i + 1}`));
  });

  it.each(rows.map((row) => [row.split("|")[1].trim(), row]))("%s names tests that exist", (_id, row) => {
    const names = cited(row);
    expect(names.length).toBeGreaterThan(0);
    for (const { file, title } of names) {
      expect(tests[file], file).toBeDefined();
      expect(tests[file].includes(`"${title}"`), `${file} has no test "${title}"`).toBe(true);
    }
  });
});
