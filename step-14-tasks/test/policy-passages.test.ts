// The tables search by meaning uses (migration 0009), on your step-14-dev
// branch: one company's passages stay its own even when a search forgets the
// company, and the rules on the columns hold.
//
// The tables start empty, and a check on an empty table proves nothing, so
// this plants the SAME passage in two companies made up for this run, then
// removes both.

import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { requireConnector, withOwnerDb } from "./helpers/db";

const RUN = crypto.randomUUID().slice(0, 8);
const OURS = `search_test_ours_${RUN}`;
const THEIRS = `search_test_theirs_${RUN}`;

// A made-up embedding: 1,024 numbers, with one that stands out.
const embedding = (position: number) =>
  `[${Array.from({ length: 1024 }, (_, i) => (i === position ? 1 : 0.001)).join(",")}]`;

const ADD_DOCUMENT = "INSERT INTO policy_documents (org_id, document_id, title, file) VALUES ($1, $2, 'Discounts', 'discounts.md')";
const ADD_PASSAGE =
  "INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, $2, $3, $4, $5, 'test')";

const asOurs = <T>(work: (db: Client) => Promise<T>, write = false) =>
  forTenant({ orgId: OURS, database: "HYPERDRIVE" }, work, { write });

// The Postgres error code a promise fails with, or undefined if it succeeds.
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: { code?: string }) => error.code,
  );

beforeAll(async () => {
  requireConnector();
  await withOwnerDb(async (db) => {
    for (const company of [OURS, THEIRS]) {
      await db.query(ADD_DOCUMENT, [company, "discounts"]);
      await db.query(ADD_PASSAGE, [company, "discounts", 3, `A rule of ${company}`, embedding(0)]);
    }
  });
});

afterAll(() => withOwnerDb((db) => db.query("DELETE FROM policy_documents WHERE org_id = ANY($1)", [[OURS, THEIRS]])));

describe("one company's passages stay its own", () => {
  // Forgets the company on purpose: only row-level security is left.
  const search = "SELECT org_id, content FROM policy_passages ORDER BY embedding <=> $1::vector LIMIT 50";

  it("never finds another company's identical passage, even with no company in the search", async () => {
    const { rows } = await asOurs((db) => db.query(search, [embedding(0)]));
    expect(rows).toEqual([{ org_id: OURS, content: `A rule of ${OURS}` }]);
  });

  it("finds nothing when no company is set", async () => {
    const { rows } = await withDb(env.HYPERDRIVE, (db) => db.query(search, [embedding(0)]));
    expect(rows).toEqual([]);
  });

  it("refuses a document or a passage written into another company", async () => {
    expect(await codeOf(asOurs((db) => db.query(ADD_DOCUMENT, [THEIRS, "planted"]), true))).toBe("42501");
    expect(await codeOf(asOurs((db) => db.query(ADD_PASSAGE, [THEIRS, "discounts", 4, "Planted", embedding(1)]), true))).toBe("42501");
  });

  it("deletes only its own document, and that document's passages with it", async () => {
    // Asks to delete every company's documents, then throws, which undoes it.
    // If the delete itself fails, result stays undefined and the check below fails.
    let result: unknown;
    await asOurs(async (db) => {
      const deleted = await db.query("DELETE FROM policy_documents RETURNING org_id");
      const left = await db.query("SELECT 1 FROM policy_passages");
      result = { deleted: deleted.rows, left: left.rowCount };
      throw new Error("undo");
    }, true).catch(() => {});
    expect(result).toEqual({ deleted: [{ org_id: OURS }], left: 0 });
  });
});

describe("the columns refuse what a search couldn't use", () => {
  // As the owner, in a transaction that is always undone.
  const attempt = (sql: string, params: unknown[]) =>
    codeOf(
      withOwnerDb(async (db) => {
        await db.query("BEGIN");
        try {
          await db.query(sql, params);
        } finally {
          await db.query("ROLLBACK").catch(() => {});
        }
      }),
    );

  it("an embedding that isn't 1,024 numbers long", async () => {
    expect(await attempt(ADD_PASSAGE, [OURS, "discounts", 5, "Too short", "[1,2,3]"])).toBe("22000"); // data_exception
  });

  it("a passage of a document that doesn't exist", async () => {
    expect(await attempt(ADD_PASSAGE, [OURS, "returns", 1, "An orphan", embedding(0)])).toBe("23503"); // foreign_key_violation
  });

  // Each sets both columns itself, so the answer doesn't depend on whether
  // npm run embed has filled them in on this branch.
  it("a product embedding that doesn't say which model made it", async () => {
    const sql = "UPDATE products SET description_embedding = $1::vector, description_model = NULL";
    expect(await attempt(sql, [embedding(0)])).toBe("23514"); // check_violation
  });

  it("a product embedding with no description to have come from", async () => {
    const sql = "UPDATE products SET description_embedding = $1::vector, description_model = 'test', description = NULL";
    expect(await attempt(sql, [embedding(0)])).toBe("23514");
  });
});

it("gives every sample product a description", async () => {
  const { rows } = await withOwnerDb((db) =>
    db.query("SELECT count(*)::int AS products, count(description)::int AS described FROM products WHERE org_id LIKE 'demo\\_%'"),
  );
  expect(rows).toEqual([{ products: 24, described: 24 }]);
});
