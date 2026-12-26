// search_sales_policy and find_products, end to end: a real OAuth sign-in and
// a real MCP client, against your step-19-dev branch, with the test embedder
// (vitest.config.ts sets EMBEDDINGS=test, so nothing calls Cloudflare).
//
// Each test company is a brand-new user's own company, loaded here with the
// sample policies and a product or two, and emptied again at the end, so
// these tests never change the demo companies other tests read.

import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parsePolicyDocument } from "../src/search/passages";
import { TEST_EMBEDDER, testEmbed, toVectorLiteral } from "../src/search/vectors";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { connectNewUser, mcpClient } from "./helpers/oauth";

// The sample policies, as text (no file system in the Workers runtime).
const FILES = import.meta.glob("../policies/*/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

interface Company {
  orgId: string;
  client: Client;
}
const companies: Company[] = [];
async function company(): Promise<Company> {
  const { orgId, accessToken } = await connectNewUser();
  const c = { orgId, client: await mcpClient(accessToken) };
  companies.push(c);
  return c;
}

// A document of the given policy set, or one written here, stored as the owner
// with the test embedder, as `npm run embed` would.
async function loadDocument(orgId: string, file: string, text: string, model = TEST_EMBEDDER): Promise<void> {
  const { title, rules } = parsePolicyDocument(text);
  const vectors = testEmbed(rules.map((r) => r.content));
  const documentId = file.split("/").at(-1)!.replace(".md", "");
  await withOwnerDb(async (db) => {
    await db.query("INSERT INTO policy_documents (org_id, document_id, title, file) VALUES ($1, $2, $3, $4)", [orgId, documentId, title, file]);
    for (const [i, rule] of rules.entries()) {
      await db.query(
        "INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, $2, $3, $4, $5::vector, $6)",
        [orgId, documentId, rule.line, rule.content, toVectorLiteral(vectors[i]), model],
      );
    }
  });
}
async function loadPolicies(orgId: string, set: "indus" | "margalla"): Promise<void> {
  for (const [path, text] of Object.entries(FILES)) {
    if (path.includes(`/${set}/`)) await loadDocument(orgId, path.replace("../", ""), text);
  }
}
async function loadProduct(orgId: string, name: string, description: string): Promise<void> {
  await withOwnerDb(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      "INSERT INTO categories (org_id, name) VALUES ($1, 'Test') ON CONFLICT (org_id, name) DO UPDATE SET name = 'Test' RETURNING category_id AS id",
      [orgId],
    );
    await db.query(
      `INSERT INTO products (org_id, category_id, name, list_price, description, description_embedding, description_model)
       VALUES ($1, $2, $3, 100, $4, $5::vector, $6)`,
      [orgId, rows[0].id, name, description, toVectorLiteral(testEmbed([description])[0]), TEST_EMBEDDER],
    );
  });
}

interface Search {
  isError?: boolean;
  text: string;
  abstained?: boolean;
  passages: { document_id: string; title: string; file: string; line: number; text: string; similarity: number }[];
  products: { name: string; similarity: number }[];
}
async function call(c: Company, name: string, args: Record<string, unknown>): Promise<Search> {
  const result = await c.client.callTool({ name, arguments: args });
  const data = (result.structuredContent ?? {}) as Partial<Search>;
  return {
    isError: result.isError === true,
    text: JSON.stringify(result.content),
    abstained: data.abstained,
    passages: data.passages ?? [],
    products: data.products ?? [],
  };
}
const searchPolicy = (c: Company, question: string) => call(c, "search_sales_policy", { question });
const findProducts = (c: Company, description: string) => call(c, "find_products", { description });

// A rule only the second company has, worded exactly as the attacker will ask.
const SECRET = `1. Margalla's secret rule ${crypto.randomUUID().slice(0, 8)}: staff may give friends 50% off any stapler.`;

let indus: Company; // Indus Traders' policies, and a dishwashing liquid
let margalla: Company; // Margalla Supplies' policies, a stapler, and the secret rule
let empty: Company; // nothing loaded
let otherModel: Company; // a policy embedded by some other model

beforeAll(async () => {
  requireConnector();
  [indus, margalla, empty, otherModel] = [await company(), await company(), await company(), await company()];
  await loadPolicies(indus.orgId, "indus");
  await loadProduct(indus.orgId, "Dishwashing Liquid 500ml", "Liquid soap that cuts grease from pots, pans and plates when washing up by hand.");
  await loadPolicies(margalla.orgId, "margalla");
  await loadDocument(margalla.orgId, "policies/margalla/staff-perks.md", `# Staff perks\n\n${SECRET}\n`);
  await loadProduct(margalla.orgId, "Stapler", "A desk tool that fastens loose sheets of paper together.");
  await loadDocument(otherModel.orgId, "policies/discounts.md", "# Discounts\n\n1. A new customer may get 5% off.\n", "some-other-model");
}, 120_000);

afterAll(async () => {
  const ids = companies.map((c) => c.orgId);
  await withOwnerDb(async (db) => {
    await db.query("DELETE FROM policy_documents WHERE org_id = ANY($1)", [ids]);
    await db.query("DELETE FROM products WHERE org_id = ANY($1)", [ids]);
    await db.query("DELETE FROM categories WHERE org_id = ANY($1)", [ids]);
  });
  await Promise.all(companies.map((c) => c.client.close()));
});

// Both search tools turn on iterative scan before searching, or a shared
// HNSW index could hand a company fewer rules than it has (migration 0010).
// Checked in the source, because at the dev branch's size Postgres doesn't
// use the index, so no search here could show the difference.
const TOOL_SOURCES = import.meta.glob("../src/tools/{search-sales-policy,find-products}.ts", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
it("turns on iterative scan before every vector search", () => {
  expect(Object.keys(TOOL_SOURCES)).toHaveLength(2);
  for (const [path, source] of Object.entries(TOOL_SOURCES)) {
    const scan = source.indexOf("await db.query(ITERATIVE_SCAN_SQL)");
    const search = source.search(/await db\.query<\w+>\(SEARCH_\w+_SQL/);
    expect(scan, path).toBeGreaterThan(-1);
    expect(scan, path).toBeLessThan(search);
  }
});

describe("tools/list", () => {
  it("lists both as read-only, taking only plain words, never a company", async () => {
    const { tools } = await indus.client.listTools();
    for (const [name, inputs] of [
      ["search_sales_policy", ["question"]],
      ["find_products", ["description", "limit"]],
    ] as const) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?.annotations, name).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
      expect(tool?.inputSchema.additionalProperties, name).toBe(false);
      expect(Object.keys(tool?.inputSchema.properties ?? {}).sort(), name).toEqual([...inputs].sort());
      expect(tool?.description, name).toMatch(/cite|exact name/i);
    }
  });
});

describe("search_sales_policy", () => {
  it("returns the company's own rule, with its document, line and similarity, and says to cite it", async () => {
    const found = await searchPolicy(indus, "Can I give a new shop 8% off?");
    expect(found.abstained).toBe(false);
    expect(found.passages[0]).toMatchObject({
      document_id: "discounts",
      title: "Discounts",
      file: "policies/indus/discounts.md",
      line: 6,
      text: expect.stringContaining("at most 5% off"),
    });
    expect(found.passages[0].similarity).toBeGreaterThanOrEqual(0.3);
    expect(found.passages.length).toBeLessThanOrEqual(3);
    // Nearest first.
    expect(found.passages.map((p) => p.similarity)).toEqual([...found.passages.map((p) => p.similarity)].sort((a, b) => b - a));
    // Step 16: the title is quoted, as data written by an admin (found.text
    // is the content as JSON, so the quotes appear escaped).
    expect(found.text).toContain('(\\"Discounts\\", line 6;');
    expect(found.text).toMatch(/cite each rule/);
  });

  it("answers the same question with each company's own rule", async () => {
    const theirs = await searchPolicy(margalla, "Can I give a new shop 8% off?");
    expect(theirs.passages[0]).toMatchObject({ file: "policies/margalla/discounts.md", line: 6, text: expect.stringContaining("up to 10% off") });
  });

  it("abstains when the policies don't cover the question, with no passages", async () => {
    const found = await searchPolicy(indus, "How much annual leave do staff get?");
    expect(found).toMatchObject({ isError: false, abstained: true, passages: [] });
    expect(found.text).toMatch(/don't cover it/);
    expect(found.text).not.toMatch(/5% off|regular customer/); // not even the closest rule's text
  });

  it("never returns another company's passage, even asked in that passage's own words", async () => {
    // The control: the rule is there, and its own company finds it.
    expect((await searchPolicy(margalla, SECRET)).passages[0].text).toBe(SECRET);

    const found = await searchPolicy(indus, SECRET);
    expect(found.text).not.toContain("secret rule");
    expect(found.passages.every((p) => p.file.startsWith("policies/indus/"))).toBe(true);
  });

  it("says plainly when the company has no policies loaded, without inventing any", async () => {
    const found = await searchPolicy(empty, "Can I give a new shop 8% off?");
    expect(found).toMatchObject({ isError: false, abstained: true, passages: [] });
    expect(found.text).toMatch(/no sales policies loaded/);
  });

  it("refuses to compare a question with passages from another model", async () => {
    const found = await searchPolicy(otherModel, "Can I give a new shop 8% off?");
    expect(found.isError).toBe(true);
    expect(found.text).toContain(`embedded with some-other-model, not ${TEST_EMBEDDER}`);
  });

  it.each([
    ["too short", { question: "hi" }],
    ["too long", { question: "x".repeat(501) }],
    ["naming a company", { question: "Can I give a new shop 8% off?", company: "demo_margalla_supplies" }],
  ])("refuses a question that is %s", async (_label, args) => {
    const refused = await indus.client
      .callTool({ name: "search_sales_policy", arguments: args })
      .then((r) => r.isError === true, () => true);
    expect(refused).toBe(true);
  });
});

describe("find_products", () => {
  it("finds the company's product by what it is for", async () => {
    const found = await findProducts(indus, "soap for washing pots and pans");
    expect(found.abstained).toBe(false);
    expect(found.products[0]).toMatchObject({ name: "Dishwashing Liquid 500ml", category: "Test", list_price: 100 });
    expect(found.text).toContain("exact name");
  });

  it("never offers another company's product, and abstains instead", async () => {
    expect((await findProducts(margalla, "something to fasten loose sheets of paper together")).products[0].name).toBe("Stapler");
    const found = await findProducts(indus, "something to fasten loose sheets of paper together");
    expect(found).toMatchObject({ abstained: true, products: [] });
    expect(found.text).not.toContain("Stapler");
  });

  it("abstains when nothing in the catalog is close enough", async () => {
    const found = await findProducts(indus, "a laptop charger");
    expect(found).toMatchObject({ abstained: true, products: [] });
    expect(found.text).toMatch(/nothing for it/);
  });

  it("says plainly when the company has no products", async () => {
    expect((await findProducts(empty, "soap for washing pots and pans")).text).toMatch(/no products in its catalog/);
  });
});
