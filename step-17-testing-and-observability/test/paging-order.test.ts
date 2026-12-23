// Step 17: paging stays in order, and skips nothing, when a number gets longer.
//
// The outbox and the audit log send their row number as text, under its own
// name (`seq::text AS seq`). A plain ORDER BY seq then sorts that text, where
// "10" comes before "9": events/poll could step over an event and never go
// back, and the newest audit entries could be missing from the first page. It
// only showed when the numbers grew a digit, so these rows cross 9 to 10, 99
// to 100 and 999 to 1000.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { type Connection, connectNewUser } from "./helpers/oauth";
import { rpc } from "./helpers/tasks";

const NUMBERS = [8, 9, 10, 11, 99, 100, 999, 1000];
const PAGE = 3;

describe("paging across a longer number", { timeout: 60_000 }, () => {
  let admin: Connection;

  beforeAll(async () => {
    requireConnector();
    admin = await connectNewUser();
    // As the owner, who may choose the numbers. They belong to a new company,
    // so they can't clash with anyone's.
    await withOwnerDb(async (db) => {
      for (const n of NUMBERS) {
        const data = { order_no: `N-${n}`, order_date: "2026-12-01", customer_name: "Test Mart", total: 100, currency: "PKR", line_count: 1 };
        await db.query(
          `INSERT INTO event_outbox (org_id, seq, name, dedupe_key, data, actor_user_id, request_id, created_at, published_at) OVERRIDING SYSTEM VALUE
           VALUES ($1, $2::int, 'order.created', $3, $4::jsonb, $5, 'test', now() - interval '1 hour' + $2::int * interval '1 second', now())`,
          [admin.orgId, n, `N-${n}`, JSON.stringify(data), admin.userId],
        );
        await db.query(
          `INSERT INTO audit_log (org_id, audit_id, actor, action, outcome, duration_ms, at) OVERRIDING SYSTEM VALUE
           VALUES ($1, $2::int, $3, 'whoami', 'ok', $2::int, now() - interval '1 hour' + $2::int * interval '1 second')`,
          [admin.orgId, n, admin.userId],
        );
      }
    });
  }, 60_000);

  afterAll(async () => {
    if (!admin) return;
    await withOwnerDb(async (db) => {
      for (const table of ["event_outbox", "audit_log"]) await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [admin.orgId]);
    });
  });

  // Every page, following the cursor each answer gives.
  async function everyPage<R>(next: (cursor: string | undefined) => Promise<{ items: R[]; cursor: string | null }>): Promise<R[]> {
    const all: R[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const answer = await next(cursor);
      all.push(...answer.items);
      if (answer.cursor === null) return all;
      cursor = answer.cursor;
    }
    throw new Error(`Still paging after 10 pages: ${JSON.stringify(all)}`);
  }
  const tool = async (name: string, args: Record<string, unknown>) =>
    (await rpc(admin.accessToken, "tools/call", { name, arguments: args })).result?.structuredContent as Record<string, unknown>;

  it("events/poll gives every event once, oldest first", async () => {
    const seen = await everyPage(async (cursor) => {
      const { result } = await rpc(admin.accessToken, "events/poll", { name: "order.created", cursor: cursor ?? "0", maxEvents: PAGE });
      const items = (result?.events as { data: { order_no: string } }[]).map((event) => event.data.order_no);
      return { items, cursor: result?.hasMore ? String(result.cursor) : null };
    });
    expect(seen).toEqual(NUMBERS.map((n) => `N-${n}`));
  });

  it("list_recent_events gives every event once, newest first", async () => {
    const seen = await everyPage(async (cursor) => {
      const page = await tool("list_recent_events", { name: "order.created", limit: PAGE, ...(cursor ? { cursor } : {}) });
      return { items: (page.events as { data: { order_no: string } }[]).map((event) => event.data.order_no), cursor: page.next_cursor as string | null };
    });
    expect(seen).toEqual(NUMBERS.toReversed().map((n) => `N-${n}`));
  });

  it("list_audit_log gives every entry once, newest first", async () => {
    const seen = await everyPage(async (cursor) => {
      const page = await tool("list_audit_log", { action: "whoami", limit: PAGE, ...(cursor ? { cursor } : {}) });
      return { items: (page.entries as { duration_ms: number }[]).map((entry) => entry.duration_ms), cursor: page.next_cursor as string | null };
    });
    expect(seen).toEqual(NUMBERS.toReversed());
  });
});
