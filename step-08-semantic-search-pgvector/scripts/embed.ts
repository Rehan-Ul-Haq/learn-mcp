// Loads a company's sales policies, and embeds its product descriptions, so
// the server can search them by meaning.
//
//   npm run embed -- <companyId> [database] [policies]
//   npm run embed:production -- <companyId> [database] [policies]
//   npm run embed:test-fixtures            the companies the tests search (below)
//
//   database   HYPERDRIVE (the shared one, the default) or HYPERDRIVE_RETAILER
//   policies   indus or margalla: which folder of policies/ to load. Without
//              it, the folder matching the company's products (copied from
//              that demo company by db:seed), or indus.
//
// For each document in the folder: one passage per numbered rule
// (src/search/passages.ts), embedded, then stored in place of that
// document's previous version, all in one transaction. Then every product
// description of the company is embedded too.
//
// Which embedder:
//   EMBEDDINGS=test   the test embedder: no network, no token. For trying the
//                     script, never for a database people search with bge-m3.
//   otherwise         bge-m3, through Workers AI's REST API, with your API
//                     token. The token goes in .dev.vars.ai (git-ignored):
//                       WORKERS_AI_ACCOUNT_ID=<your Cloudflare account ID>
//                       WORKERS_AI_API_TOKEN=<a token with Workers AI permission>
//                     These names don't start with CLOUDFLARE_, so cf never
//                     picks them up for deploys. The token is never printed.
//
// The tests embed their questions with the test embedder, and a search only
// compares rows from its own model. So the companies the tests search on your
// dev branch (both demo companies, and retailer_test in the dedicated
// database) are loaded with the test embedder, always: embed:test-fixtures.
// Your real companies get bge-m3. Don't load the demo companies with bge-m3 on
// the dev branch, or the search tests fail with a model mismatch.
//
// Like db:seed, it runs on your computer and connects as the owner. The
// owner skips row-level security, so every statement names the company.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";
import { type DatabaseBinding, SHARED_DATABASE } from "../src/db/databases.ts";
import { describeDatabaseUrl } from "../src/db/url.ts";
import { DOCUMENT_ID, parsePolicyDocument } from "../src/search/passages.ts";
import { BGE_M3, checkVectors, embeddingsMode, TEST_EMBEDDER, testEmbed, toVectorLiteral } from "../src/search/vectors.ts";
import { databaseArgument, ownerUrl } from "./owner-url.ts";

const STEP_DIR = join(import.meta.dirname, "..");
const POLICY_SETS = ["indus", "margalla"] as const;
type PolicySet = (typeof POLICY_SETS)[number];
const DEMO_COMPANIES: Record<string, PolicySet> = { demo_indus_traders: "indus", demo_margalla_supplies: "margalla" };
// The companies the tests search, and where they live.
const TEST_FIXTURES: [string, DatabaseBinding][] = [
  ["demo_indus_traders", "HYPERDRIVE"],
  ["demo_margalla_supplies", "HYPERDRIVE"],
  ["retailer_test", "HYPERDRIVE_RETAILER"],
];
const COMPANY_ID = /^[A-Za-z0-9_-]{1,64}$/; // the same rule as the tenant_id domain
const BATCH = 32; // texts per call to Workers AI

interface LoadedDocument {
  documentId: string;
  title: string;
  file: string;
  rules: { line: number; content: string }[];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--test-fixtures") {
    process.env.EMBEDDINGS = "test";
    for (const [company, database] of TEST_FIXTURES) await load(company, database, undefined);
    return;
  }
  const [company, databaseName, policySet] = args;
  if (!company || !COMPANY_ID.test(company)) {
    throw new Error("Give the company's ID: npm run embed -- <companyId>. The whoami tool shows it as companyId.");
  }
  if (policySet !== undefined && !POLICY_SETS.includes(policySet as PolicySet)) {
    throw new Error(`Unknown policies "${policySet}". Use one of: ${POLICY_SETS.join(", ")}`);
  }
  await load(company, databaseArgument(databaseName), policySet as PolicySet | undefined);
}

async function load(company: string, database: DatabaseBinding, chosen: PolicySet | undefined): Promise<void> {
  if (database !== SHARED_DATABASE && company in DEMO_COMPANIES) {
    throw new Error(`${company} is a demo company. Demo companies live in the shared database only.`);
  }
  const connectionString = ownerUrl(database);
  const db = new Client({ connectionString, connectionTimeoutMillis: 15_000 });
  await db.connect();
  try {
    console.log(`\n${company} on ${describeDatabaseUrl(connectionString)}`);
    if (database !== SHARED_DATABASE) await refuseOtherCompanies(db, company);

    const policySet = chosen ?? DEMO_COMPANIES[company] ?? (await matchingPolicySet(db, company));
    const documents = await readPolicies(policySet);
    const { rows: products } = await db.query<{ product_id: string; description: string }>(
      "SELECT product_id::text, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
      [company],
    );
    if (products.length === 0) console.log("  This company has no products with a description (run db:seed first to copy some).");

    // Everything is embedded first, so no transaction stays open while the
    // model works, and nothing is stored unless every vector is good.
    const passages = documents.flatMap((d) => d.rules.map((rule) => rule.content));
    const { model, vectors } = await embedAll([...passages, ...products.map((p) => p.description)]);
    console.log(`  Policies: policies/${policySet}/. Model: ${model}.`);

    await db.query("BEGIN");
    try {
      let next = 0;
      for (const document of documents) {
        // Replaces the previous version: deleting the document deletes its
        // passages (ON DELETE CASCADE), so no old rule is left to be cited.
        await db.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2", [company, document.documentId]);
        await db.query("INSERT INTO policy_documents (org_id, document_id, title, file) VALUES ($1, $2, $3, $4)", [
          company,
          document.documentId,
          document.title,
          document.file,
        ]);
        for (const rule of document.rules) {
          await db.query(
            `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
             VALUES ($1, $2, $3, $4, $5::vector, $6)`,
            [company, document.documentId, rule.line, rule.content, toVectorLiteral(vectors[next++]), model],
          );
        }
        console.log(`  ${document.file.padEnd(34)} ${document.rules.length} passages`);
      }
      let embedded = 0;
      for (const product of products) {
        // Only if the description is still the one that was embedded.
        const { rowCount } = await db.query(
          `UPDATE products SET description_embedding = $3::vector, description_model = $4
            WHERE org_id = $1 AND product_id = $2 AND description = $5`,
          [company, product.product_id, toVectorLiteral(vectors[next++]), model, product.description],
        );
        embedded += rowCount ?? 0;
      }
      console.log(`  ${embedded} product description(s) embedded.`);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    await db.end();
  }
}

// A dedicated database belongs to one company. Rows of any other company
// there mean the wrong database or the wrong ID, so nothing is written.
async function refuseOtherCompanies(db: Client, company: string): Promise<void> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT (SELECT count(*) FROM products WHERE org_id <> $1) + (SELECT count(*) FROM policy_documents WHERE org_id <> $1) AS n`,
    [company],
  );
  if (Number(rows[0].n) > 0) {
    throw new Error("This dedicated database holds another company's rows. Nothing was changed: check the company ID and the database.");
  }
}

// db:seed copies one demo company's products, so their names say which
// company's policies fit: a food distributor's, or an office supplier's.
async function matchingPolicySet(db: Client, company: string): Promise<PolicySet> {
  const { rows } = await db.query<{ margalla: number; total: number }>(
    `SELECT count(*) FILTER (WHERE name = ANY($2))::int AS margalla, count(*)::int AS total FROM products WHERE org_id = $1`,
    [company, ["A4 Paper Ream", "Ball Pens (box of 50)", "Box Files (pack of 10)", "Stapler", "Whiteboard Markers (12)"]],
  );
  return rows[0].total > 0 && rows[0].margalla === rows[0].total ? "margalla" : "indus";
}

async function readPolicies(policySet: PolicySet): Promise<LoadedDocument[]> {
  const folder = join(STEP_DIR, "policies", policySet);
  const files = (await readdir(folder)).filter((name) => name.endsWith(".md")).sort();
  if (files.length === 0) throw new Error(`policies/${policySet}/ has no .md files.`);
  return Promise.all(
    files.map(async (name) => {
      const documentId = name.slice(0, -".md".length);
      if (!DOCUMENT_ID.test(documentId)) throw new Error(`policies/${policySet}/${name}: name files in lowercase-with-hyphens.md`);
      try {
        const { title, rules } = parsePolicyDocument(await readFile(join(folder, name), "utf8"));
        return { documentId, title, file: `policies/${policySet}/${name}`, rules };
      } catch (error) {
        throw new Error(`policies/${policySet}/${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }),
  );
}

async function embedAll(texts: string[]): Promise<{ model: string; vectors: number[][] }> {
  if (embeddingsMode(process.env.EMBEDDINGS) === "test") {
    return { model: TEST_EMBEDDER, vectors: checkVectors(testEmbed(texts), texts.length, TEST_EMBEDDER) };
  }
  const account = process.env.WORKERS_AI_ACCOUNT_ID?.trim();
  const token = process.env.WORKERS_AI_API_TOKEN?.trim();
  if (!account || !token) {
    throw new Error(
      "WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN are not set. Put them in .dev.vars.ai (see .dev.vars.example), " +
        "or run with EMBEDDINGS=test to try the script without the real model.",
    );
  }
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += BATCH) {
    const batch = texts.slice(start, start + BATCH);
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/run/${BGE_M3}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: batch }),
    });
    const body = (await response.json().catch(() => null)) as {
      success?: boolean;
      result?: { data?: unknown };
      errors?: { message?: string }[];
    } | null;
    if (!response.ok || !body?.success) {
      // Cloudflare's own reasons (a token without Workers AI permission, a
      // wrong account ID, the free allowance used up). They never include the token.
      const reasons = body?.errors?.map((e) => e.message).filter(Boolean).join("; ") || "no reason given";
      throw new Error(`Workers AI refused the request (HTTP ${response.status}): ${reasons}`);
    }
    vectors.push(...checkVectors(body.result?.data, batch.length, BGE_M3));
  }
  return { model: BGE_M3, vectors };
}

main().catch((error: unknown) => {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
