// add_policy_document, end to end: a real sign-in and MCP client, against
// your step-17-dev branch, with the test embedder (EMBEDDINGS=test).
//
// Each test company is a new user's own company, emptied again at the end.

import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_EMBEDDER } from "../src/search/vectors";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { type Connection, connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";
import { callConfirmed } from "./helpers/confirm";

interface Person {
  orgId: string;
  client: Client;
}
const people: Person[] = [];
async function person(connect: Promise<Connection>): Promise<Person> {
  const { orgId, accessToken } = await connect;
  const p = { orgId, client: await mcpClient(accessToken) };
  people.push(p);
  return p;
}

interface Answer {
  isError: boolean;
  text: string;
  data: Record<string, unknown>;
}
async function call(p: Person, name: string, args: Record<string, unknown>): Promise<Answer> {
  // Step 16: replacing a document needs the person's confirmation; this
  // completes it the way test/helpers/confirm.ts describes.
  const result = await callConfirmed(p.client, name, args);
  return { isError: result.isError === true, text: JSON.stringify(result.content), data: (result.structuredContent ?? {}) as Record<string, unknown> };
}
const save = (p: Person, document_id: string, text: string) => call(p, "add_policy_document", { document_id, text });
const search = async (p: Person, question: string) =>
  ((await call(p, "search_sales_policy", { question })).data.passages ?? []) as { file: string; title: string; line: number; text: string }[];

// What is stored, read as the owner: the rules of one document, in order.
const storedRules = (orgId: string, documentId: string) =>
  withOwnerDb(
    async (db) =>
      (
        await db.query<{ line: number; content: string; embedding_model: string }>(
          "SELECT line, content, embedding_model FROM policy_passages WHERE org_id = $1 AND document_id = $2 ORDER BY line",
          [orgId, documentId],
        )
      ).rows,
  );

const RETURNS_V1 = [
  "# Returns",
  "",
  "Written by our store manager.",
  "1. Unopened goods may be returned within 7 days for a full refund.",
  "2. Opened food items cannot be returned unless they are damaged.",
  "3. Refunds are paid by bank transfer within 10 working days.",
].join("\n");
const RETURNS_V2 = ["# Returns", "", "1. Nothing may be returned after 3 days.", "2. Refunds are given as store credit only."].join("\n");

let admin: Person; // an admin of their own company
let member: Person; // a plain member of the same company
let otherAdmin: Person; // an admin of another company

beforeAll(async () => {
  requireConnector();
  admin = await person(connectNewUser());
  member = await person(connectMemberOf(admin.orgId));
  otherAdmin = await person(connectNewUser());
}, 60_000);

afterAll(async () => {
  await withOwnerDb((db) => db.query("DELETE FROM policy_documents WHERE org_id = ANY($1)", [[...new Set(people.map((p) => p.orgId))]]));
  await Promise.all(people.map((p) => p.client.close()));
});

it("is listed as a write that replaces, safe to repeat, taking only a name and the text", async () => {
  const tool = (await admin.client.listTools()).tools.find((t) => t.name === "add_policy_document");
  expect(tool?.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
  expect(tool?.inputSchema.additionalProperties).toBe(false);
  // Step 16: `confirmation` carries the two-call fallback's token.
  expect(Object.keys(tool?.inputSchema.properties ?? {}).sort()).toEqual(["confirmation", "document_id", "text"]);
});

it("refuses a member with a clear 403, and saves nothing", async () => {
  const refused = await save(member, "returns", RETURNS_V1);
  expect(refused.isError).toBe(true);
  expect(refused.text).toMatch(/Forbidden \(403\): only company admins can add or replace policy documents/);
  expect(await storedRules(admin.orgId, "returns")).toEqual([]);
});

describe("an admin", () => {
  it("adds a document: one passage per numbered rule, cited at its line in the text, searchable at once", async () => {
    const saved = await save(admin, "returns", RETURNS_V1);
    expect(saved.isError).toBe(false);
    expect(saved.data).toEqual({ document_id: "returns", title: "Returns", rules: 3, replaced: false, model: TEST_EMBEDDER });

    // The intro line isn't a rule, so the rules sit on lines 4 to 6.
    expect((await storedRules(admin.orgId, "returns")).map((r) => r.line)).toEqual([4, 5, 6]);
    // Everyone in the company can search it, not only admins.
    const found = await search(member, "Can a customer send back unopened goods and get a refund?");
    expect(found[0]).toMatchObject({
      title: "Returns",
      line: 4,
      file: "returns.md (added with add_policy_document)",
      text: "1. Unopened goods may be returned within 7 days for a full refund.",
    });
  });

  it("replaces the whole previous version, leaving none of its rules to be cited", async () => {
    const saved = await save(admin, "returns", RETURNS_V2);
    expect(saved.data).toMatchObject({ rules: 2, replaced: true });
    expect(saved.text).toContain("replaced the previous version");
    expect((await storedRules(admin.orgId, "returns")).map((r) => r.content)).toEqual([
      "1. Nothing may be returned after 3 days.",
      "2. Refunds are given as store credit only.",
    ]);
    const found = await search(admin, "Unopened goods may be returned within 7 days for a full refund.");
    expect(found.map((p) => p.text).join("\n")).not.toContain("within 7 days");
  });

  it("gets the same result saving the same document twice", async () => {
    const before = await storedRules(admin.orgId, "returns");
    expect((await save(admin, "returns", RETURNS_V2)).data).toMatchObject({ rules: 2, replaced: true });
    expect(await storedRules(admin.orgId, "returns")).toEqual(before);
  });

  it("replaces only its own company's document, never another company's with the same name", async () => {
    await save(otherAdmin, "returns", RETURNS_V1);
    await save(admin, "returns", RETURNS_V2);
    expect(await storedRules(otherAdmin.orgId, "returns")).toHaveLength(3);
  });
});

describe("a document that can't be stored is refused clearly, and the saved version stays", () => {
  const rules = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}. Rule number ${i + 1}.`).join("\n");

  it.each([
    ["too large", `# Returns\n\n${"Background. ".repeat(1700)}\n1. A rule.`, /characters long; the limit is 20,000/],
    ["too many rules", `# Returns\n\n${rules(51)}`, /51 rules; the limit is 50/],
    ["a rule that is too long", `# Returns\n\n1. ${"x".repeat(1000)}`, /longer than 1000 characters/],
    ["no title", "1. A rule without a title.", /needs a title line/],
    ["no numbered rules", "# Returns\n\nJust some text.", /no numbered rules/],
  ])("%s", async (_label, text, message) => {
    const before = await storedRules(admin.orgId, "returns");
    const refused = await save(admin, "returns", text);
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(message);
    expect(refused.text).toContain("Nothing was saved.");
    expect(await storedRules(admin.orgId, "returns")).toEqual(before);
  });

  it.each([
    ["a name with capitals or spaces", { document_id: "Returns Policy", text: RETURNS_V2 }],
    ["a name over 64 characters", { document_id: "a".repeat(65), text: RETURNS_V2 }],
    ["a text far over the limit", { document_id: "returns", text: "x".repeat(100_001) }],
    ["a company to save into", { document_id: "returns", text: RETURNS_V2, company: "demo_margalla_supplies" }],
  ])("refuses %s", async (_label, args) => {
    const refused = await admin.client
      .callTool({ name: "add_policy_document", arguments: args })
      .then((r) => r.isError === true, () => true);
    expect(refused).toBe(true);
  });
});
