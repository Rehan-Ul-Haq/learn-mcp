// Replacing one of a company's policy documents (add_policy_document).
// All three run in one transaction (forTenant, write: true), so a search
// sees either the old version or the new one, never a mix or nothing.
//   $1 is always the company, from the verified token.

// Deleting the document deletes its passages too (ON DELETE CASCADE in
// migration 0009), so no rule of the old version is left to be cited.
export const DELETE_DOCUMENT_SQL = `
DELETE FROM policy_documents
 WHERE org_id = $1 AND document_id = $2
RETURNING document_id`;

// Step 16: whether the document exists, so replacing it asks for confirmation
// first and adding a new one doesn't.
export const DOCUMENT_EXISTS_SQL = `
SELECT title FROM policy_documents
 WHERE org_id = $1 AND document_id = $2`;

export const INSERT_DOCUMENT_SQL = `
INSERT INTO policy_documents (org_id, document_id, title, file)
VALUES ($1, $2, $3, $4)`;

// All the rules in one statement: arrays of lines, texts and embeddings,
// unnested into rows. One round trip to Neon instead of one per rule.
//   $3 lines   $4 texts   $5 embeddings as text ([0.1,...])   $6 the model
export const INSERT_PASSAGES_SQL = `
INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
SELECT $1, $2, r.line, r.content, r.embedding::vector, $6
  FROM unnest($3::int[], $4::text[], $5::text[]) AS r(line, content, embedding)`;
