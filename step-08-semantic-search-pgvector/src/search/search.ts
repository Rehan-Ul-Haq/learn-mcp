// Search by meaning: the SQL and the rules the two search tools share
// (search_sales_policy and find_products).
//
// The question is embedded first (src/search/embed.ts), then compared with
// the stored embeddings inside forTenant, so row-level security shows only the
// signed-in company's rows. Every query also says org_id = $1 itself: the
// company comes only from the verified token, and the query check
// (test/query-check.test.ts) fails any query that forgets it.

// With .ts, so the scripts on your computer (Node) can import this file too.
import { BGE_M3, TEST_EMBEDDER } from "./vectors.ts";

// The lowest similarity a search accepts (book lesson 19.15). Below it, the
// tool abstains instead of handing the model the closest wrong rule.
// Similarity is 1 minus cosine distance: 1 means the same meaning.
//   bge-m3: set from the question set (npm run eval:retrieval -- --model
//     bge-m3). The off-topic questions scored at most 0.48 and the weakest
//     expected rule 0.57, so 0.52 sits between them, with room on both
//     sides. Measured on twelve questions only: see NOTES.md.
//   the test embedder: the book's value for its word-list stand-in.
export const SEARCH_THRESHOLDS: Record<string, number> = {
  [BGE_M3]: 0.52,
  [TEST_EMBEDDER]: 0.3,
};

// Run first in every search transaction, before a query that orders by
// distance. With the HNSW indexes (migration 0010), an index scan returns
// its nearest rows from every company, and only then are other companies'
// rows removed: a company could get fewer rules than it has, or none. With
// iterative scan, the index keeps going until it has enough rows that pass
// the filter, in exact distance order (strict_order). LOCAL: it ends with
// the transaction, so it can't carry over to another request on a pooled
// connection.
export const ITERATIVE_SCAN_SQL = "SET LOCAL hnsw.iterative_scan = strict_order";

export const POLICY_RESULTS = 3;
export const DEFAULT_PRODUCT_RESULTS = 5;
export const MAX_PRODUCT_RESULTS = 10;

// The nearest passages, nearest first. Ordering by the distance itself
// (embedding <=> $2), with a LIMIT, is the form a vector index can serve
// later; ordering by the similarity column couldn't use one (lesson 19.13).
//   $1 the company   $2 the question's embedding   $3 its model   $4 how many
export const SEARCH_POLICIES_SQL = `
SELECT p.document_id,
       d.title,
       d.file,
       p.line,
       p.content                                  AS text,
       (1 - (p.embedding <=> $2::vector))::float8 AS similarity
  FROM policy_passages AS p
  JOIN policy_documents AS d ON d.org_id = p.org_id AND d.document_id = p.document_id
 WHERE p.org_id = $1
   AND p.embedding_model = $3
 ORDER BY p.embedding <=> $2::vector
 LIMIT $4`;

// When a search finds no rows at all: which models the company's passages
// were embedded with, if any.
export const POLICY_MODELS_SQL = `
SELECT embedding_model AS model, count(*)::int AS rows
  FROM policy_passages
 WHERE org_id = $1
 GROUP BY embedding_model`;

export const SEARCH_PRODUCTS_SQL = `
SELECT p.name,
       c.name                                                AS category,
       p.list_price::float8                                  AS list_price,
       p.description,
       (1 - (p.description_embedding <=> $2::vector))::float8 AS similarity
  FROM products AS p
  JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
 WHERE p.org_id = $1
   AND p.description_model = $3
 ORDER BY p.description_embedding <=> $2::vector
 LIMIT $4`;

// The same, for product descriptions. A null model means a description that
// hasn't been embedded yet.
export const PRODUCT_MODELS_SQL = `
SELECT description_model AS model, count(*)::int AS rows
  FROM products
 WHERE org_id = $1
 GROUP BY description_model`;

// Two decimals are plenty for the model to read, and keep the result small.
export function roundSimilarity(similarity: number): number {
  return Math.round(similarity * 100) / 100;
}

// Why a search found no rows to compare, in words for the model, or null
// when the company has rows from this model (and the search simply found
// nothing close enough).
//   none       nothing loaded yet: honest to say so
//   mismatch   loaded with another model: a setup problem, never "not covered"
export function whyNothingToCompare(
  rows: { model: string | null; rows: number }[],
  model: string,
): { kind: "none" | "mismatch"; models: string[] } | null {
  if (rows.some((r) => r.model === model)) return null;
  const others = rows.filter((r) => r.model !== null).map((r) => r.model as string);
  return others.length > 0 ? { kind: "mismatch", models: others } : { kind: "none", models: [] };
}
