# Step 08 notes: search by meaning with pgvector

## Reflection

> **Draft.** Lessons collected while building. At the end of the step, rewrite them in my own words as the three lines the checklist asks for: what I learned, what was hard and how I got past it, and what I will learn next on my own.

### Collected along the way

- **Embed before the transaction, not inside it** (prompt 6, `add_policy_document`). Calling the AI model can take a second or two. If that happens inside the database transaction, the transaction sits open the whole time, holding a pooled connection and locking the rows it has changed. So I make the embeddings first, then open `forTenant` only to delete the old document and save the new one. If the model fails, the database hasn't been touched yet. Rule 25 in [learning/learning.md](../learning/learning.md#the-design-rules-i-will-reuse).
