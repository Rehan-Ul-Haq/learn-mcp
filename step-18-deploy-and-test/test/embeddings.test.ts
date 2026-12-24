// Embeddings and passages, without a database or a network: what embed()
// accepts from the model, the test embedder, and the policies on disk.

import { describe, expect, it } from "vitest";
import { embed } from "../src/search/embed";
import { parsePolicyDocument, PolicyFormatError } from "../src/search/passages";
import { BGE_M3, checkVectors, cosineSimilarity, EMBEDDING_DIMENSIONS, embeddingsMode, TEST_EMBEDDER, testEmbed } from "../src/search/vectors";

// A stand-in for the AI binding that answers with whatever a test gives it.
const fakeAi = (answer: (texts: string[]) => unknown) => ({
  run: (async (_model: string, input: { text: string[] }) => answer(input.text)) as unknown as Ai["run"],
});
const vectorOf = (n: number) => Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === n % EMBEDDING_DIMENSIONS ? 1 : 0.01));

describe("embed() with Workers AI", () => {
  it("returns one 1,024-number vector per text, with the model's name", async () => {
    const ai = fakeAi((texts) => ({ shape: [texts.length, 1024], data: texts.map((_, i) => vectorOf(i)) }));
    const result = await embed(["one", "two"], { ai, mode: "workers-ai" });
    expect(result.model).toBe(BGE_M3);
    expect(result.vectors.map((v) => v.length)).toEqual([1024, 1024]);
  });

  it("sends long lists in batches, and keeps every vector in order", async () => {
    const batches: number[] = [];
    let n = 0;
    const ai = fakeAi((texts) => {
      batches.push(texts.length);
      return { data: texts.map(() => vectorOf(n++)) };
    });
    const result = await embed(Array.from({ length: 70 }, (_, i) => `rule ${i}`), { ai, mode: "workers-ai" });
    expect(batches).toEqual([32, 32, 6]);
    expect(result.vectors.map((v) => v.indexOf(1))).toEqual(Array.from({ length: 70 }, (_, i) => i));
  });

  it.each([
    ["the wrong length", () => ({ data: [new Array(768).fill(0.1)] }), "768 numbers for text 1, not 1024"],
    ["too few vectors", () => ({ data: [] }), "returned 0 vectors for 1 text(s)"],
    ["no data at all", () => ({ request_id: "abc" }), "returned no vectors"],
    ["something that isn't a number", () => ({ data: [[...vectorOf(0).slice(1), "x"]] }), "other than numbers"],
    ["all zeros", () => ({ data: [new Array(1024).fill(0)] }), "all zeros"],
  ])("fails loudly on %s", async (_label, answer, message) => {
    await expect(embed(["a rule"], { ai: fakeAi(answer), mode: "workers-ai" })).rejects.toThrow(message);
  });

  it("explains a failed call, such as the free allowance used up", async () => {
    const ai = {
      run: (async () => {
        throw new Error("4006: you have used up your daily free allocation of 10,000 neurons");
      }) as unknown as Ai["run"],
    };
    // A fixed message with only the code: Workers AI's own text never
    // reaches the model (step 16, SECURITY.md R9).
    const failure = embed(["a rule"], { ai, mode: "workers-ai" });
    await expect(failure).rejects.toThrow("Workers AI couldn't embed the text right now (error 4006). Try again in a moment.");
    await expect(failure).rejects.not.toThrow(/neurons/);
  });

  it("refuses an empty text instead of asking the model", async () => {
    await expect(embed(["a rule", "  "], { mode: "test" })).rejects.toThrow("empty text");
  });

  it("uses the test embedder in tests, from EMBEDDINGS (so tests never call Cloudflare)", async () => {
    expect((await embed(["a rule"])).model).toBe(TEST_EMBEDDER);
  });

  it("accepts only the two embedders it knows", () => {
    expect(embeddingsMode(undefined)).toBe("workers-ai");
    expect(embeddingsMode("test")).toBe("test");
    expect(() => embeddingsMode("openai")).toThrow('must be "workers-ai" or "test"');
  });
});

describe("the test embedder", () => {
  const similarity = (a: string, b: string) => cosineSimilarity(...(testEmbed([a, b]) as [number[], number[]]));

  it("gives the same numbers every time, 1,024 of them, scaled to length 1", () => {
    const [a, b] = [testEmbed(["Unopened goods may be returned"])[0], testEmbed(["Unopened goods may be returned"])[0]];
    expect(a).toEqual(b);
    expect(a).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(Math.hypot(...a)).toBeCloseTo(1, 10);
    expect(() => checkVectors(testEmbed(["anything", ""]), 2, TEST_EMBEDDER)).not.toThrow();
  });

  it("puts different words for the same idea close together, and unrelated texts far apart", () => {
    expect(similarity("Do we need a PO?", "A purchase order is required")).toBeGreaterThan(0.3);
    expect(similarity("Can the shop get money back?", "Refunds are credited to the customer")).toBeGreaterThan(0.3);
    // They share one ordinary word ("get"), so not zero, but far below the
    // 0.3 the test embedder's searches will need (book lesson 19.15).
    expect(similarity("How much annual leave do staff get?", "A new customer may get at most 5% off list price")).toBeLessThan(0.15);
  });

  it("doesn't mistake a word for a longer one that starts the same way", () => {
    expect(similarity("off", "office")).toBeLessThan(0.1);
  });
});

describe("the policies", () => {
  // Every policy file, as text (the tests run in the Workers runtime, which
  // has no file system, so Vite bundles them in).
  const FILES = import.meta.glob("../policies/*/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const documents = Object.entries(FILES).map(([path, text]) => ({ path: path.replace("../", ""), text, ...parsePolicyDocument(text) }));

  it("has three documents for each of the two companies", () => {
    expect(documents.map((d) => d.path).sort()).toEqual([
      "policies/indus/credit-terms.md",
      "policies/indus/discounts.md",
      "policies/indus/returns.md",
      "policies/margalla/credit-terms.md",
      "policies/margalla/discounts.md",
      "policies/margalla/returns.md",
    ]);
  });

  it("splits each into one passage per numbered rule, at the line a person sees in the file", () => {
    for (const document of documents) {
      expect(document.rules.map((r) => r.content.split(".")[0]), document.path).toEqual(["1", "2", "3", "4", "5"]);
      const lines = document.text.split("\n");
      for (const rule of document.rules) expect(lines[rule.line - 1].trim(), document.path).toBe(rule.content);
    }
  });

  it("gives a new Indus customer a lower discount limit than a new Margalla customer", () => {
    const newCustomerRule = (path: string) => documents.find((d) => d.path === path)!.rules[1].content;
    expect(newCustomerRule("policies/indus/discounts.md")).toContain("at most 5% off");
    expect(newCustomerRule("policies/margalla/discounts.md")).toContain("up to 10% off");
  });
});

describe("parsePolicyDocument", () => {
  it("reads the title and the numbered rules, and leaves other lines out", () => {
    expect(parsePolicyDocument("# Returns\r\n\r\nSome intro.\r\n1. First rule.\r\n  2.  Second rule. \r\n- not a rule\r\n")).toEqual({
      title: "Returns",
      rules: [
        { line: 4, content: "1. First rule." },
        { line: 5, content: "2.  Second rule." },
      ],
    });
  });

  it.each([
    ["no title", "1. A rule.", "title line"],
    ["no rules", "# Returns\n\nJust text.", "no numbered rules"],
    ["a rule that is too long", `# Returns\n1. ${"x".repeat(1000)}`, "longer than 1000"],
    ["too many rules", `# Returns\n${Array.from({ length: 51 }, (_, i) => `${i + 1}. Rule.`).join("\n")}`, "limit is 50"],
  ])("refuses a document with %s", (_label, text, message) => {
    expect(() => parsePolicyDocument(text)).toThrow(PolicyFormatError);
    expect(() => parsePolicyDocument(text)).toThrow(message);
  });
});
