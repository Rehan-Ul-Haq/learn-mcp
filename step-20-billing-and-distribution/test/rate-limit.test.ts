// Step 11: the per-user rate limit on write tools. At most WRITE_LIMIT calls
// per WRITE_WINDOW_MS, counted exactly in the user's UserState Durable Object
// (takeWriteToken), and checked at the start of every write tool
// (checkWriteLimit in src/state/rate-limit.ts).
//
// The first tests drive the object directly, with a fixed `now`, so the
// window's edges are tested to the millisecond without waiting a minute. The
// last ones go through a real MCP client, the way Claude or ChatGPT calls.

import type { Client } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { rateLimitedResult } from "../src/state/rate-limit";
import { WRITE_LIMIT, WRITE_WINDOW_MS } from "../src/state/user-state";
import { userState } from "../src/state/user-state-client";
import { requireConnector } from "./helpers/db";
import { type Connection, connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";

let counter = 0;
// A fresh, valid ID for each call, so no two tests share an object.
function freshId(prefix: string): string {
  counter += 1;
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}_${counter}`;
}
const freshUser = () => ({ orgId: freshId("org"), userId: freshId("user") });

// A fixed moment, so the window's arithmetic is exact.
const T = Date.UTC(2026, 11, 21, 9, 0, 0);

// Uses up a user's whole allowance at `now`.
async function useAll(user: { orgId: string; userId: string }, now: number): Promise<void> {
  const state = userState(user);
  for (let i = 0; i < WRITE_LIMIT; i++) expect((await state.takeWriteToken(now)).ok).toBe(true);
}

describe("takeWriteToken: 20 write calls a minute, per user", () => {
  it("lets exactly 20 of 25 simultaneous calls through, and tells the rest to wait the full minute", async () => {
    const state = userState(freshUser());
    // All 25 are sent at once. The object takes them one at a time, so no two
    // can see the same free slot: exactly WRITE_LIMIT pass.
    const results = await Promise.all(Array.from({ length: 25 }, () => state.takeWriteToken(T)));
    const passed = results.filter((r) => r.ok);
    const refused = results.filter((r) => !r.ok);
    expect(passed).toHaveLength(WRITE_LIMIT);
    expect(refused).toHaveLength(25 - WRITE_LIMIT);
    // Each slot was handed out once: remaining counts down 19, 18, ... 0.
    expect(passed.map((r) => (r.ok ? r.remaining : -1)).sort((a, b) => a - b)).toEqual(
      Array.from({ length: WRITE_LIMIT }, (_, i) => i),
    );
    // All 20 were taken at T, so the first frees at T + 60 s: 60 seconds away.
    for (const r of refused) expect(r).toEqual({ ok: false, retryAfterSeconds: WRITE_WINDOW_MS / 1000 });
  });

  it("slides: a call is refused 1 ms before the oldest leaves the window, and allowed at the window's edge", async () => {
    const user = freshUser();
    const state = userState(user);
    await useAll(user, T);

    // 59.999 s later all 20 are still in the window. The oldest leaves it in
    // 1 ms, which rounds up to 1 second (never 0, so the model really waits).
    expect(await state.takeWriteToken(T + WRITE_WINDOW_MS - 1)).toEqual({ ok: false, retryAfterSeconds: 1 });

    // Half-way through, the wait is the rest of the minute, rounded up.
    expect(await state.takeWriteToken(T + 30_500)).toEqual({ ok: false, retryAfterSeconds: 30 });

    // At exactly 60 s the calls from T are dropped (DELETE ... WHERE at <=
    // now - window), so the next call passes with the whole allowance but
    // itself left.
    expect(await state.takeWriteToken(T + WRITE_WINDOW_MS)).toEqual({ ok: true, remaining: WRITE_LIMIT - 1 });
  });

  it("frees slots one at a time as old calls leave, not all at once", async () => {
    const user = freshUser();
    const state = userState(user);
    // 10 calls at T, 10 at T + 30 s: full.
    for (let i = 0; i < 10; i++) await state.takeWriteToken(T);
    for (let i = 0; i < 10; i++) await state.takeWriteToken(T + 30_000);
    expect((await state.takeWriteToken(T + 45_000)).ok).toBe(false);
    // At T + 60 s only the first 10 have left: 10 slots, then refused again,
    // with the wait set by the calls from T + 30 s (30 s more).
    for (let i = 0; i < 10; i++) expect((await state.takeWriteToken(T + 60_000)).ok).toBe(true);
    expect(await state.takeWriteToken(T + 60_000)).toEqual({ ok: false, retryAfterSeconds: 30 });
  });

  it("keeps separate counts for two users, and for the same user ID in two companies", async () => {
    const orgId = freshId("org");
    const ana = { orgId, userId: freshId("user_ana") };
    const omar = { orgId, userId: freshId("user_omar") };
    const anaElsewhere = { orgId: freshId("org_other"), userId: ana.userId };

    await useAll(ana, T);
    expect((await userState(ana).takeWriteToken(T)).ok).toBe(false);

    // Ana's script used her limit up; her colleague and Ana herself in another
    // company are untouched.
    expect(await userState(omar).takeWriteToken(T)).toEqual({ ok: true, remaining: WRITE_LIMIT - 1 });
    expect(await userState(anaElsewhere).takeWriteToken(T)).toEqual({ ok: true, remaining: WRITE_LIMIT - 1 });
  });
});

describe("rateLimitedResult: a recoverable error written for the model", () => {
  it("says nothing was saved and exactly when to try again", () => {
    const result = rateLimitedResult(12);
    expect(result.isError).toBe(true);
    const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join(" ");
    expect(text).toContain("12 seconds");
    expect(text).toContain("Nothing was saved");
    expect(result.structuredContent).toMatchObject({ error: "rate_limited", retry_after_seconds: 12, limit: WRITE_LIMIT });
  });

  it("says 1 second, not 1 seconds", () => {
    const text = rateLimitedResult(1).content.map((part) => (part.type === "text" ? part.text : "")).join(" ");
    expect(text).toContain("1 second.");
  });
});

// Through a real MCP client, with real tokens.
type Result = { isError: boolean; text: string; data: Record<string, unknown> };

async function callTool(user: Connection, name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const client: Client = await mcpClient(user.accessToken);
  try {
    const result = await client.callTool({ name, arguments: args });
    return { isError: result.isError === true, text: JSON.stringify(result.content), data: (result.structuredContent ?? {}) as Record<string, unknown> };
  } finally {
    await client.close();
  }
}

describe("write tools check the limit first", () => {
  it("update_company_settings refuses once the user's 20 are used, and changes nothing", async () => {
    requireConnector();
    const ana = await connectNewUser();
    const before = await callTool(ana, "get_company_settings");
    expect(before.isError).toBe(false);

    // Use up Ana's allowance directly, as 20 earlier write calls would have.
    // The tool reaches the same object: its name comes from the same verified
    // company and user.
    await useAll({ orgId: ana.orgId, userId: ana.userId }, Date.now());

    const newCurrency = before.data.currency === "USD" ? "EUR" : "USD";
    const result = await callTool(ana, "update_company_settings", { currency: newCurrency });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Rate limit reached");
    expect(result.text).toContain("Nothing was saved");
    expect(result.text).toMatch(/Try again in \d+ seconds?/);
    expect(result.data).toMatchObject({ error: "rate_limited" });
    expect(result.data.retry_after_seconds).toBeGreaterThan(0);
    expect(result.data.retry_after_seconds).toBeLessThanOrEqual(WRITE_WINDOW_MS / 1000);

    // Read tools aren't limited, and the setting is unchanged.
    const after = await callTool(ana, "get_company_settings");
    expect(after.isError).toBe(false);
    expect(after.data).toEqual(before.data);
  });

  it("counts a member's refused admin-only calls too: the limit comes before the 403", async () => {
    const ana = await connectNewUser();
    const bilal = await connectMemberOf(ana.orgId);
    await useAll({ orgId: bilal.orgId, userId: bilal.userId }, Date.now());

    // Bilal would get 403 here, but his limit is checked first.
    const result = await callTool(bilal, "invite_member", { email: "someone@example.com" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Rate limit reached");
    expect(result.text).not.toContain("Forbidden (403)");

    // Ana's own limit, in the same company, is untouched.
    const invited = await callTool(ana, "invite_member", { email: `invited-${crypto.randomUUID()}@example.com` });
    expect(invited.isError).toBe(false);
  });
});
