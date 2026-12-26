// Step 11: the UserState Durable Object (src/state/user-state.ts), reached
// only through userState(ctx) (src/state/user-state-client.ts). These run in
// the local Workers runtime, which runs Durable Objects itself: no Cloudflare
// account and no Neon needed.
//
// Every test makes its own users (fresh IDs), so no two tests share an
// object, and a test never sees state another one left behind.

import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { MAX_LINES, MAX_QUANTITY } from "../src/sales/create-order";
import { DRAFT_TTL_MS } from "../src/state/user-state";
import { userState } from "../src/state/user-state-client";

let counter = 0;
// A fresh, valid ID (letters, digits, _ and -) for each call.
function freshId(prefix: string): string {
  counter += 1;
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}_${counter}`;
}

describe("userState(ctx): one object per user per company", () => {
  it("never shares an object between two users with the same user ID in different companies", async () => {
    // The same person (same user ID) is a member of two companies.
    const userId = freshId("user");
    const inIndus = { orgId: freshId("org_indus"), userId };
    const inMargalla = { orgId: freshId("org_margalla"), userId };

    // Two different Durable Object IDs: Cloudflare gives each its own storage.
    const ids = [inIndus, inMargalla].map((ctx) => userState(ctx).id);
    expect(ids[0]!.equals(ids[1]!)).toBe(false);

    // And the state really is separate: a draft in one company is invisible
    // in the other, in both directions.
    await userState(inIndus).addToDraft({ customer: "Indus Traders", items: [{ product: "Steel bolts", quantity: 5 }] });
    const otherCompany = await userState(inMargalla).viewDraft();
    expect(otherCompany).toMatchObject({ customer: null, items: [], version: 0 });

    await userState(inMargalla).addToDraft({ items: [{ product: "Copper wire", quantity: 2 }] });
    const firstCompany = await userState(inIndus).viewDraft();
    expect(firstCompany.items).toEqual([{ product: "Steel bolts", quantity: 5 }]);
    expect(firstCompany.customer).toBe("Indus Traders");
  });

  it("gives two users in the same company two objects", async () => {
    const orgId = freshId("org");
    const ana = { orgId, userId: freshId("user_ana") };
    const omar = { orgId, userId: freshId("user_omar") };
    await userState(ana).addToDraft({ items: [{ product: "Steel bolts", quantity: 1 }] });
    expect((await userState(omar).viewDraft()).items).toEqual([]);
  });

  it("reaches the same object on every request from the same user", async () => {
    // Two separate stubs, as two separate /mcp requests would make.
    const ana = { orgId: freshId("org"), userId: freshId("user") };
    await userState(ana).addToDraft({ items: [{ product: "Steel bolts", quantity: 3 }] });
    const later = await userState({ ...ana }).viewDraft();
    expect(later.items).toEqual([{ product: "Steel bolts", quantity: 3 }]);
    expect(userState(ana).id.equals(env.USER_STATE.idFromName(`org:${ana.orgId}:user:${ana.userId}`))).toBe(true);
  });

  it.each([
    { orgId: "org:a", userId: "user" },
    { orgId: "org", userId: "a:user:b" },
    { orgId: "", userId: "user" },
  ])("refuses a malformed ID instead of naming an object with it: %j", (ctx) => {
    expect(() => userState(ctx)).toThrow("malformed");
  });
});

describe("the draft order in UserState", () => {
  const someone = () => ({ orgId: freshId("org"), userId: freshId("user") });

  it("starts empty", async () => {
    expect(await userState(someone()).viewDraft()).toEqual({
      customer: null,
      orderDate: null,
      items: [],
      version: 0,
      updatedAt: null,
    });
  });

  it("adds quantities for a product already in the draft, ignoring capitals", async () => {
    const state = userState(someone());
    await state.addToDraft({ customer: "Indus Traders", orderDate: "2026-12-20", items: [{ product: "Steel bolts", quantity: 4 }] });
    const result = await state.addToDraft({ items: [{ product: "steel BOLTS", quantity: 6 }, { product: "Copper wire", quantity: 1 }] }, 1_000);
    expect(result).toEqual({
      ok: true,
      draft: {
        customer: "Indus Traders", // kept: the second change didn't name one
        orderDate: "2026-12-20",
        items: [
          { product: "Copper wire", quantity: 1 },
          { product: "Steel bolts", quantity: 10 }, // the first spelling stays
        ],
        version: 2,
        updatedAt: 1_000,
      },
    });
  });

  it("keeps one customer per draft, unless the products are said to be for the new name", async () => {
    const state = userState(someone());
    await state.addToDraft({ customer: "Indus Traders" });
    // No products yet, so there is nothing to mix up.
    expect(await state.addToDraft({ customer: "Margalla Supplies", items: [{ product: "Steel bolts", quantity: 4 }] })).toMatchObject({ ok: true });
    expect(await state.addToDraft({ customer: "Indus Traders", items: [{ product: "Nuts", quantity: 1 }] })).toMatchObject({
      ok: false,
      problem: expect.stringContaining('for "Margalla Supplies"'),
    });
    expect(await state.viewDraft()).toMatchObject({ customer: "Margalla Supplies", items: [{ product: "Steel bolts", quantity: 4 }], version: 2 });
    expect(await state.addToDraft({ customer: "Indus Traders", keepProducts: true })).toMatchObject({
      ok: true,
      draft: { customer: "Indus Traders", items: [{ product: "Steel bolts", quantity: 4 }] },
    });
  });

  it("refuses a change that breaks a limit, and stores nothing from it", async () => {
    const state = userState(someone());
    await state.addToDraft({ items: [{ product: "Steel bolts", quantity: MAX_QUANTITY }] });

    const tooMany = await state.addToDraft({ customer: "Indus Traders", items: [{ product: "Steel bolts", quantity: 1 }] });
    expect(tooMany).toMatchObject({ ok: false, problem: expect.stringContaining(`${MAX_QUANTITY}`) });

    const repeated = await state.addToDraft({ items: [{ product: "Nuts", quantity: 1 }, { product: "nuts", quantity: 2 }] });
    expect(repeated).toMatchObject({ ok: false, problem: expect.stringContaining("more than once") });

    const lines = Array.from({ length: MAX_LINES }, (_, i) => ({ product: `Product ${i}`, quantity: 1 }));
    const tooManyLines = await state.addToDraft({ items: lines });
    expect(tooManyLines).toMatchObject({ ok: false, problem: expect.stringContaining(`at most ${MAX_LINES}`) });

    const badDate = await state.addToDraft({ orderDate: "2026-13-40" });
    expect(badDate.ok).toBe(false);

    // None of the refused changes touched the draft.
    expect(await state.viewDraft()).toMatchObject({ customer: null, items: [{ product: "Steel bolts", quantity: MAX_QUANTITY }], version: 1 });
  });

  it("removes products by name, ignoring capitals, and reports names that weren't there", async () => {
    const state = userState(someone());
    await state.addToDraft({ customer: "Indus Traders", items: [{ product: "Steel bolts", quantity: 4 }, { product: "Copper wire", quantity: 1 }] });
    const result = await state.removeFromDraft(["STEEL BOLTS", "Golden spoons"]);
    expect(result).toMatchObject({
      ok: true,
      notInDraft: ["Golden spoons"],
      draft: { customer: "Indus Traders", items: [{ product: "Copper wire", quantity: 1 }], version: 2 },
    });
  });

  it("changes nothing when none of the products is in the draft", async () => {
    const state = userState(someone());
    await state.addToDraft({ items: [{ product: "Steel bolts", quantity: 4 }] });
    expect(await state.removeFromDraft(["Golden spoons"])).toMatchObject({ ok: false, problem: expect.stringContaining("None of these") });
    expect(await state.removeFromDraft([])).toMatchObject({ ok: false });
    expect(await state.viewDraft()).toMatchObject({ items: [{ product: "Steel bolts", quantity: 4 }], version: 1 });
  });

  it("clears the draft but keeps counting versions", async () => {
    const state = userState(someone());
    await state.addToDraft({ customer: "Indus Traders", items: [{ product: "Steel bolts", quantity: 1 }] });
    expect(await state.clearDraft()).toEqual({ customer: null, orderDate: null, items: [], version: 2, updatedAt: null });
  });

  it("clearDraftIf clears only the version it was given (check-and-set)", async () => {
    const state = userState(someone());
    const { draft } = (await state.addToDraft({ items: [{ product: "Steel bolts", quantity: 1 }] })) as { ok: true; draft: { version: number } };

    // The user adds to the draft while the order is being saved...
    await state.addToDraft({ items: [{ product: "Copper wire", quantity: 2 }] });
    // ...so clearing the version that was read leaves their addition alone.
    expect(await state.clearDraftIf(draft.version)).toBe(false);
    expect((await state.viewDraft()).items).toHaveLength(2);

    const now = await state.viewDraft();
    expect(await state.clearDraftIf(now.version)).toBe(true);
    expect((await state.viewDraft()).items).toEqual([]);
  });
});

describe("the 24-hour clean-up alarm", () => {
  const someone = () => ({ orgId: freshId("org"), userId: freshId("user") });

  // Moves the draft's last change back in time, as if the user had walked away.
  async function ageDraft(state: ReturnType<typeof userState>, byMs: number): Promise<void> {
    await runInDurableObject(state, (_instance, ctx) => {
      ctx.storage.sql.exec("UPDATE draft SET updated_at = ? WHERE id = 1", Date.now() - byMs);
    });
  }
  async function alarmAt(state: ReturnType<typeof userState>): Promise<number | null> {
    return runInDurableObject(state, (_instance, ctx) => ctx.storage.getAlarm());
  }

  it("is set for 24 hours after each change to the draft", async () => {
    const state = userState(someone());
    expect(await alarmAt(state)).toBeNull(); // no draft, no alarm
    const before = Date.now();
    await state.addToDraft({ items: [{ product: "Steel bolts", quantity: 1 }] });
    const at = await alarmAt(state);
    expect(at).toBeGreaterThanOrEqual(before + DRAFT_TTL_MS);
    expect(at).toBeLessThanOrEqual(Date.now() + DRAFT_TTL_MS);
  });

  it("clears a draft untouched for 24 hours", async () => {
    const state = userState(someone());
    await state.addToDraft({ customer: "Indus Traders", items: [{ product: "Steel bolts", quantity: 1 }] });
    await ageDraft(state, DRAFT_TTL_MS);
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await state.viewDraft()).toMatchObject({ customer: null, items: [], updatedAt: null });
    expect(await alarmAt(state)).toBeNull(); // nothing left to clean: it sleeps for good
  });

  it("keeps a draft touched since, and sets the alarm for its new expiry", async () => {
    const state = userState(someone());
    await state.addToDraft({ items: [{ product: "Steel bolts", quantity: 1 }] });
    // An old alarm firing (late, or twice) for a draft changed an hour ago.
    await ageDraft(state, 60 * 60 * 1000);
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect((await state.viewDraft()).items).toHaveLength(1);
    const at = await alarmAt(state);
    expect(at).toBeGreaterThan(Date.now() + DRAFT_TTL_MS - 60 * 60 * 1000 - 5_000);
    expect(at).toBeLessThanOrEqual(Date.now() + DRAFT_TTL_MS - 60 * 60 * 1000 + 5_000);
  });

  it("doesn't clear a draft while it is being submitted", async () => {
    const state = userState(someone());
    await state.addToDraft({ customer: "Indus Traders", items: [{ product: "Steel bolts", quantity: 1 }] });
    await ageDraft(state, DRAFT_TTL_MS);
    expect((await state.beginSubmit()).ok).toBe(true);
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect((await state.viewDraft()).items).toHaveLength(1);
  });

  it("does nothing, twice, for a draft that is already empty", async () => {
    const state = userState(someone());
    await state.addToDraft({ items: [{ product: "Steel bolts", quantity: 1 }] });
    await state.clearDraft();
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await runDurableObjectAlarm(state)).toBe(false); // no alarm was set again
    expect((await state.viewDraft()).items).toEqual([]);
  });
});
