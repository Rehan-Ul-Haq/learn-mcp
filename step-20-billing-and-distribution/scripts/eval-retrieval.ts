// Measures retrieval with the question set (evals/retrieval.json, book
// lesson 19.16): does each question find its rule in the top three, and
// does each off-topic question abstain?
//
//   npm run eval:retrieval                          the test embedder (what CI runs)
//   npm run eval:retrieval -- --model bge-m3        the real model (needs .dev.vars.ai)
//   npm run eval:retrieval -- --model bge-m3 --threshold 0.55   try another threshold
//
// With the test embedder (what CI runs) it exits with an error when either
// number is below the pass mark in the file, so a change that breaks the
// search fails the build before a user sees a wrong citation. With bge-m3 it
// reports the numbers to record in NOTES.md, without failing.
//
// It runs on your computer, with no database: the sample policies are split
// with the same code as npm run embed (src/search/passages.ts), embedded with
// the same model, ranked by the same cosine similarity pgvector computes, and
// kept by the same threshold rule as search_sales_policy (src/search/search.ts).
// That the SQL ranks the same way is proved by test/search-tools.test.ts,
// against the dev branch.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parsePolicyDocument } from "../src/search/passages.ts";
import { POLICY_RESULTS, SEARCH_THRESHOLDS } from "../src/search/search.ts";
import { cosineSimilarity, type EmbeddingsMode } from "../src/search/vectors.ts";
import { embedTexts } from "./workers-ai.ts";

const STEP_DIR = join(import.meta.dirname, "..");

interface Question {
  id: string;
  company: string;
  question: string;
  expect: { document: string; line: number } | "abstain";
}
interface QuestionSet {
  pass: { found_in_top_three: number; abstained: number };
  questions: Question[];
}
interface Passage {
  company: string;
  document: string;
  line: number;
  text: string;
}

async function main(): Promise<void> {
  const chosen = option("--model", "test");
  if (chosen !== "test" && chosen !== "bge-m3") throw new Error('--model must be "test" or "bge-m3".');
  const mode: EmbeddingsMode = chosen === "bge-m3" ? "workers-ai" : "test";

  const set = JSON.parse(await readFile(join(STEP_DIR, "evals", "retrieval.json"), "utf8")) as QuestionSet;
  const companies = [...new Set(set.questions.map((q) => q.company))];
  const passages = (await Promise.all(companies.map(readPolicies))).flat();
  for (const q of set.questions) {
    if (q.expect === "abstain") continue;
    const expected = q.expect;
    if (!passages.some((p) => p.company === q.company && p.document === expected.document && p.line === expected.line)) {
      throw new Error(`${q.id} expects ${expected.document}:${expected.line}, but policies/${q.company}/ has no rule there.`);
    }
  }

  // Passages and questions, embedded together by the same model.
  const { model, vectors } = await embedTexts([...passages.map((p) => p.text), ...set.questions.map((q) => q.question)], mode);
  const passageVectors = vectors.slice(0, passages.length);
  const questionVectors = vectors.slice(passages.length);
  const threshold = Number(option("--threshold", String(SEARCH_THRESHOLDS[model])));
  if (!(threshold > 0 && threshold < 1)) throw new Error("--threshold must be a number between 0 and 1.");

  // Each question's three nearest rules in its own company, as the tool ranks them.
  const ranked = set.questions.map((q, i) => ({
    q,
    top: passages
      .map((p, j) => ({ p, similarity: cosineSimilarity(questionVectors[i], passageVectors[j]) }))
      .filter((r) => r.p.company === q.company)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, POLICY_RESULTS),
  }));

  console.log(`Model: ${model}   threshold: ${threshold}   (similarity = 1 - cosine distance)\n`);
  const score = (t: number) => {
    let found = 0;
    let abstained = 0;
    for (const { q, top } of ranked) {
      const kept = top.filter((r) => r.similarity >= t);
      if (q.expect === "abstain") abstained += kept.length === 0 ? 1 : 0;
      else found += kept.some((r) => isExpected(r.p, q)) ? 1 : 0;
    }
    return { found, abstained };
  };

  for (const { q, top } of ranked) {
    const kept = top.filter((r) => r.similarity >= threshold);
    const ok = q.expect === "abstain" ? kept.length === 0 : kept.some((r) => isExpected(r.p, q));
    const expected = q.expect === "abstain" ? "abstain" : `${q.expect.document}:${q.expect.line}`;
    console.log(`${ok ? "✓" : "✗"} ${q.id.padEnd(11)} expects ${expected.padEnd(15)} "${q.question}"`);
    for (const r of top) {
      const mark = isExpected(r.p, q) ? "←" : " ";
      console.log(`    ${r.similarity.toFixed(2)} ${r.similarity >= threshold ? "kept " : "below"} ${mark} ${r.p.document}:${r.p.line}  ${r.p.text.slice(0, 64)}`);
    }
  }

  // Where the threshold can go: above every off-topic question's best score,
  // and at or below every expected rule's score (when it ranks in the top three).
  const offTopicBest = Math.max(...ranked.filter(({ q }) => q.expect === "abstain").map(({ top }) => top[0]?.similarity ?? 0));
  const expectedScores = ranked
    .filter(({ q }) => q.expect !== "abstain")
    .map(({ q, top }) => top.find((r) => isExpected(r.p, q))?.similarity)
    .filter((s): s is number => s !== undefined);
  const lowestExpected = Math.min(...expectedScores);
  console.log(
    `\nThe threshold separates the set when it is above ${offTopicBest.toFixed(2)} (the best off-topic score) ` +
      `and at or below ${lowestExpected.toFixed(2)} (the lowest-scoring expected rule).` +
      (offTopicBest < lowestExpected ? ` Midpoint: ${((offTopicBest + lowestExpected) / 2).toFixed(2)}.` : " No threshold does: they overlap."),
  );
  const answerable = set.questions.filter((q) => q.expect !== "abstain").length;
  const offTopic = set.questions.length - answerable;
  console.log("\nThreshold  found in top 3  abstained   (* the one in use)");
  for (let t = 0.3; t <= 0.801; t += 0.05) {
    const s = score(t);
    console.log(`  ${t.toFixed(2)}${Math.abs(t - threshold) < 1e-9 ? "*" : " "}      ${String(s.found).padStart(2)} of ${answerable}        ${s.abstained} of ${offTopic}`);
  }

  const result = score(threshold);
  console.log(
    `\nFound in the top three: ${result.found} of ${answerable} (pass mark ${set.pass.found_in_top_three}). ` +
      `Abstained when it should: ${result.abstained} of ${offTopic} (pass mark ${set.pass.abstained}).`,
  );
  const passes = result.found >= set.pass.found_in_top_three && result.abstained >= set.pass.abstained;
  if (mode === "workers-ai") {
    // The real model is measured, not gated: CI can't call it, and its
    // numbers go in NOTES.md with the threshold they were measured at.
    console.log(
      `${passes ? "✓ At or above" : "• Below"} the pass mark, which CI enforces for the test embedder only. ` +
        "Record this run, and the threshold, in NOTES.md.",
    );
    return;
  }
  if (!passes) throw new Error("Retrieval is below the pass mark.");
  console.log("✓ Retrieval passes.");
}

function isExpected(p: Passage, q: Question): boolean {
  return q.expect !== "abstain" && p.document === q.expect.document && p.line === q.expect.line;
}

async function readPolicies(company: string): Promise<Passage[]> {
  const folder = join(STEP_DIR, "policies", company);
  const files = (await readdir(folder)).filter((name) => name.endsWith(".md")).sort();
  const documents = await Promise.all(files.map(async (name) => ({ name, ...parsePolicyDocument(await readFile(join(folder, name), "utf8")) })));
  return documents.flatMap((d) => d.rules.map((rule) => ({ company, document: d.name.slice(0, -3), line: rule.line, text: rule.content })));
}

function option(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

main().catch((error: unknown) => {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
