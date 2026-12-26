-- 0010: VECTOR INDEXES for search by meaning
--
-- HNSW (Hierarchical Navigable Small World) is a map of which embeddings
-- are near which, in layers, like motorways, main roads and streets. A search
-- follows the roads that get closer to the question, so it checks a small
-- part of the rows instead of all of them. It is approximate: very fast on
-- millions of rows, and it can now and then miss a true nearest row.
--
-- At today's size (a dozen rules per company) Postgres doesn't use it: it
-- compares every row of the company exactly, in well under a millisecond,
-- and EXPLAIN shows a Seq Scan. The index starts to matter at many thousands
-- of rows, when comparing them all gets slow. Created now, so it is there
-- when the tables grow.
--
-- vector_cosine_ops: the index must use the same distance as the searches
-- (<=>, cosine distance), or Postgres can't use it for them.
--
-- One index for all companies has a catch (book lesson 19.13): it returns
-- its nearest rows from EVERY company, and only then are other companies'
-- rows removed (by WHERE org_id = $1 and row-level security). A company
-- could get fewer rules than it has, or none, and a wrong "not covered". So
-- the search tools turn on pgvector's iterative scan in their transaction
-- (src/search/search.ts, ITERATIVE_SCAN_SQL): the index keeps scanning until
-- it has found enough of this company's rows.
--
-- Rows with no embedding (a product whose description isn't embedded yet)
-- are simply not in the index.

CREATE INDEX policy_passages_embedding_hnsw ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_hnsw ON products USING hnsw (description_embedding vector_cosine_ops);
