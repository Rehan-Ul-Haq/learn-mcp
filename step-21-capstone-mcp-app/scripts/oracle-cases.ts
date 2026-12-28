// Reading verification/oracle.md, and the match rule written there. No network
// and no files, so test/oracle.test.ts can check it: a comparison that is too
// kind would call a wrong answer right.

export interface OracleCase {
  id: string;
  user: "indus" | "margalla";
  kind: string;
  question: string;
  expected: string;
}

export function readCases(markdown: string, known: readonly string[]): OracleCase[] {
  const cases: OracleCase[] = [];
  const seen = new Set<string>();
  for (const line of markdown.split("\n")) {
    if (!/^\| [OX]\d+ \|/.test(line)) continue;
    const [id, keep, kind, askedBy, question, , , expected] = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (seen.has(id)) throw new Error(`${id} is in oracle.md twice`);
    seen.add(id);
    if (keep === "no") continue;
    if (keep !== "yes") throw new Error(`${id}: write yes or no under Keep`);
    const user = askedBy.toLowerCase();
    if (user !== "indus" && user !== "margalla") throw new Error(`${id}: "Asked by" is ${askedBy}, not Indus or Margalla`);
    if (!expected) throw new Error(`${id} is kept but has no answer`);
    if (!known.includes(id)) throw new Error(`${id} is kept, but scripts/verify-oracle.ts doesn't know which tool answers it`);
    cases.push({ id, user, kind, question, expected });
  }
  if (!cases.some((c) => c.id.startsWith("O"))) throw new Error("No case is kept in oracle.md");
  if (!cases.some((c) => c.id.startsWith("X"))) throw new Error("oracle.md has no case that is meant to fail");
  return cases;
}

// Exact, but for capitals and spaces. A ranking keeps its order; in any other
// list the order doesn't matter.
export function sameAnswer(c: Pick<OracleCase, "kind" | "expected">, actual: string): boolean {
  const items = (text: string) => text.toLowerCase().split(";").map((item) => item.trim().replace(/\s+/g, " "));
  const [a, b] = [items(c.expected), items(actual)];
  if (c.kind !== "Top N") [a, b].forEach((list) => list.sort());
  return a.length === b.length && a.every((item, i) => item === b[i]);
}
