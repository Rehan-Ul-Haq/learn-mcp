// The order Workflow, run for real in the Workers runtime with Cloudflare's
// introspection helpers. Orders are made older in the database instead of
// waiting for days. The email binding writes to a local file here: nobody gets mail.

import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { approveOrder, cancelOrder, createOrder, markSent, readOrder } from "../src/inventory/orders";
import { orderChanged, startReminders } from "../src/reminders/start";
import { DAILY_LIMIT, waitingOrder } from "../src/reminders/store";
import { orderRunName } from "../src/tenant/names";
import { requireConnector, withOwnerDb } from "./helpers/db";
import { deleteCompanies, newActor, run, seed } from "./helpers/inventory";
import { type Connection, connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";

let ana: Connection; // a manager
let bilal: Connection; // another
let sana: Connection; // staff
let other: Connection; // a manager of another company
const loner = newActor(); // a company with no people at all
const who = () => ({ orgId: ana.orgId, userId: sana.userId });

beforeAll(async () => {
  requireConnector();
  [ana, other] = await Promise.all([connectNewUser(), connectNewUser()]);
  [bilal, sana] = await Promise.all([connectMemberOf(ana.orgId, undefined, "manager"), connectMemberOf(ana.orgId)]);
  await Promise.all([seed(ana.orgId, "hardware"), seed(other.orgId, "hardware"), seed(loner.orgId, "hardware")]);
}, 90_000);
afterAll(() => deleteCompanies([ana.orgId, other.orgId, loner.orgId]));

type Who = { orgId: string; userId: string };
const raise = async (by: Who = who(), quantity = 25) =>
  (await run(by, (db) => createOrder(db, by, { supplier: "Lahore Steel Traders", items: [{ product: "LCK-MRT", quantity }] }))).order_no; // over the limit: it waits
// As if `column` had happened that many days earlier, and an hour more.
const age = (orgId: string, order_no: string, days: number, column: "raised_at" | "approved_at") =>
  withOwnerDb((db) => db.query(`UPDATE purchase_orders SET ${column} = ${column} - make_interval(days => $3, hours => 1) WHERE org_id = $1 AND order_no = $2`, [orgId, order_no, days]));
const reminders = async (orgId: string, order_no: string) =>
  (
    await withOwnerDb((db) =>
      db.query(
        `SELECT r.kind, r.days, r.result, r.sent, r.failed FROM order_reminders AS r JOIN purchase_orders AS o ON o.org_id = r.org_id AND o.order_id = r.order_id
          WHERE r.org_id = $1 AND o.order_no = $2 ORDER BY r.reminded_at`,
        [orgId, order_no],
      ),
    )
  ).rows;
async function watch(orgId: string, order_no: string) {
  const spy = await introspectWorkflowInstance(env.ORDER_REMINDERS, orderRunName({ orgId }, order_no));
  await spy.modify(async (m) => {
    await m.disableRetryDelays();
  });
  return spy;
}

describe("an order that waits", { timeout: 90_000 }, () => {
  it("is reminded about, wakes when it changes, and is left alone once it is finished", async () => {
    const order_no = await raise();
    await age(ana.orgId, order_no, 1, "raised_at");
    await using spy = await watch(ana.orgId, order_no);
    expect(await startReminders(who(), order_no)).toBe(true);

    // Day 1: both managers, not the staff member who raised it.
    const first = (await spy.waitForStepResult({ name: "look 1" })) as { managers: string[] };
    expect([...first.managers].sort()).toEqual([ana.userId, bilal.userId].sort());
    await spy.waitForStepResult({ name: "record 1" });
    expect(await reminders(ana.orgId, order_no)).toEqual([{ kind: "waiting", days: 1, result: "sent", sent: 2, failed: 0 }]);
    // Then it sleeps until day 3: 47 hours.
    expect(((await spy.waitForStepResult({ name: "look 2" })) as { ms: number }).ms / 3_600_000).toBeCloseTo(47, 0);

    // Approved, and forgotten for two days. The event wakes the run.
    await run(who(), (db) => approveOrder(db, { orgId: ana.orgId, userId: ana.userId }, order_no));
    await age(ana.orgId, order_no, 2, "approved_at");
    await orderChanged(who(), order_no);
    await spy.waitForStepResult({ name: "record 3" });
    expect((await reminders(ana.orgId, order_no))[1]).toMatchObject({ kind: "unsent", days: 2, sent: 2 });

    // The order card tells the story, with no addresses.
    const order = await run(who(), (db) => readOrder(db, ana.orgId, order_no));
    expect(order.reminders).toMatchObject([
      { about: "waiting 1 day(s) for approval", result: "emailed 2 manager(s)" },
      { about: "approved 2 day(s) ago but not sent", result: "emailed 2 manager(s)" },
    ]);
    // So does the audit log, under the service's own name.
    const audit = await withOwnerDb((db) => db.query("SELECT actor, outcome FROM audit_log WHERE org_id = $1 AND action = 'order_reminder'", [ana.orgId]));
    expect(audit.rows).toEqual([{ actor: "service:reminders", outcome: "ok" }, { actor: "service:reminders", outcome: "ok" }]);

    await run(who(), (db) => cancelOrder(db, { orgId: ana.orgId, userId: ana.userId }, order_no, "Not needed"));
    await orderChanged(who(), order_no);
    await expect(spy.waitForStatus("complete")).resolves.not.toThrow();
    expect(await reminders(ana.orgId, order_no)).toHaveLength(2);
  });

  it("writes to nobody who isn't a manager of that company at the moment of sending", async () => {
    const demoted = await connectMemberOf(ana.orgId, undefined, "manager");
    await env.AUTH_DB.prepare("UPDATE member SET role = 'staff' WHERE userId = ? AND organizationId = ?").bind(demoted.userId, ana.orgId).run();
    const order_no = await raise();
    await age(ana.orgId, order_no, 1, "raised_at");
    const facts = await forTenant(who(), (db) => waitingOrder(db, ana.orgId, order_no));
    await using spy = await watch(ana.orgId, order_no);
    // The look saw a manager who was demoted since, a stranger, and another company's manager.
    await spy.modify((m) =>
      m.mockStepResult({ name: "look 1" }, { do: "remind", kind: "waiting", days: 1, counted_from: facts!.counted_from, orderId: facts!.id, managers: [demoted.userId, sana.userId, other.userId], notEmailed: null }),
    );
    await startReminders(who(), order_no);
    for (const i of [1, 2, 3]) expect(await spy.waitForStepResult({ name: `email 1.${i}` })).toBe("skipped");
    await spy.waitForStepResult({ name: "look 2" });
    expect(await reminders(ana.orgId, order_no)).toEqual([]);
  });

  it("sends nothing about an order that was approved between the look and the email", async () => {
    const order_no = await raise();
    await age(ana.orgId, order_no, 1, "raised_at");
    const facts = await forTenant(who(), (db) => waitingOrder(db, ana.orgId, order_no));
    await run(who(), (db) => approveOrder(db, { orgId: ana.orgId, userId: ana.userId }, order_no));
    await using spy = await watch(ana.orgId, order_no);
    await spy.modify((m) =>
      m.mockStepResult({ name: "look 1" }, { do: "remind", kind: "waiting", days: 1, counted_from: facts!.counted_from, orderId: facts!.id, managers: [ana.userId], notEmailed: null }),
    );
    await startReminders(who(), order_no);
    expect(await spy.waitForStepResult({ name: "email 1.1" })).toBe("skipped");
  });
});

describe("when something goes wrong", { timeout: 90_000 }, () => {
  it("one manager's email fails every time: the other still gets theirs, and the order says so", async () => {
    const order_no = await raise();
    await age(ana.orgId, order_no, 3, "raised_at");
    await using spy = await watch(ana.orgId, order_no);
    await spy.modify((m) => m.mockStepError({ name: "email 1.1" }, new Error("The email service is away")));
    await startReminders(who(), order_no);
    await spy.waitForStepResult({ name: "record 1" });
    expect(await reminders(ana.orgId, order_no)).toEqual([{ kind: "waiting", days: 3, result: "partly", sent: 1, failed: 1 }]);
  });

  it("the database is away: the run looks again later instead of dying", async () => {
    const order_no = await raise();
    await age(ana.orgId, order_no, 1, "raised_at");
    await using spy = await watch(ana.orgId, order_no);
    await spy.modify(async (m) => {
      await m.mockStepError({ name: "look 1" }, new Error("Neon didn't answer"));
      await m.disableSleeps([{ name: "look again later 1" }]);
    });
    await startReminders(who(), order_no);
    await spy.waitForStepResult({ name: "record 2" });
    expect(await reminders(ana.orgId, order_no)).toMatchObject([{ kind: "waiting", days: 1, sent: 2 }]);
  });

  it("a company with no manager, or with too many reminders that day, is recorded and not emailed", async () => {
    const order_no = await raise(loner);
    await age(loner.orgId, order_no, 1, "raised_at");
    {
      await using spy = await watch(loner.orgId, order_no);
      await startReminders(loner, order_no);
      await spy.waitForStepResult({ name: "record 1" });
      expect(await reminders(loner.orgId, order_no)).toMatchObject([{ result: "nobody", sent: 0 }]);
    }
    const flood = await raise(loner);
    await age(loner.orgId, flood, 1, "raised_at");
    await withOwnerDb((db) =>
      db.query(
        `INSERT INTO order_reminders (org_id, order_id, kind, counted_from, days, result)
         SELECT $1::text, (SELECT order_id FROM purchase_orders WHERE org_id = $1 AND order_no = $2), 'late', '2020-01-01', n, 'sent' FROM generate_series(1, $3::int) AS n`,
        [loner.orgId, order_no, DAILY_LIMIT],
      ),
    );
    await using spy = await watch(loner.orgId, flood);
    await startReminders(loner, flood);
    await spy.waitForStepResult({ name: "record 1" });
    expect(await reminders(loner.orgId, flood)).toMatchObject([{ result: "over_limit", sent: 0 }]);
  });

  it("refuses params that aren't ours", async () => {
    const id = `order_bad_${crypto.randomUUID()}`;
    await using spy = await introspectWorkflowInstance(env.ORDER_REMINDERS, id);
    await env.ORDER_REMINDERS.create({ id, params: { orderNo: "PO-261227-AAAAA", orgId: ana.orgId } });
    await expect(spy.waitForStatus("errored")).resolves.not.toThrow();
  });
});

describe("a server with email off", { timeout: 90_000 }, () => {
  it("emails nobody, and shows the reminder on the order as not emailed", async () => {
    const order_no = await raise();
    await age(ana.orgId, order_no, 1, "raised_at");
    const { EMAIL } = env;
    const bindings = env as { EMAIL?: SendEmail };
    delete bindings.EMAIL;
    try {
      await using spy = await watch(ana.orgId, order_no);
      await startReminders(who(), order_no);
      // There are managers, but no email step is planned for them.
      expect(await spy.waitForStepResult({ name: "look 1" })).toMatchObject({ do: "remind", managers: [], notEmailed: "email_off" });
      expect(await spy.waitForStepResult({ name: "look 2" })).toMatchObject({ do: "wait" });
    } finally {
      bindings.EMAIL = EMAIL;
    }
    expect(await reminders(ana.orgId, order_no)).toEqual([{ kind: "waiting", days: 1, result: "email_off", sent: 0, failed: 0 }]);
    const order = await run(who(), (db) => readOrder(db, ana.orgId, order_no));
    expect(order.reminders).toMatchObject([{ about: "waiting 1 day(s) for approval", result: "shown in the app only, because email is switched off" }]);
  });
});

describe("whose order it is", { timeout: 90_000 }, () => {
  it("a run for another company's order number finds nothing and stops", async () => {
    const order_no = await raise(); // Ana's
    await using spy = await watch(other.orgId, order_no);
    await startReminders({ orgId: other.orgId, userId: other.userId }, order_no);
    expect(await spy.waitForStepResult({ name: "look 1" })).toEqual({ do: "stop" });
    expect(await reminders(ana.orgId, order_no)).toEqual([]);
  });

  it("the same order number in two companies has two runs, and a change wakes only its own", async () => {
    // Both have the sample data's DEM03, which has waited 5 days and has no run.
    const order_no = (await withOwnerDb((db) => db.query("SELECT order_no FROM purchase_orders WHERE org_id = $1 AND order_no LIKE '%DEM03'", [ana.orgId]))).rows[0].order_no as string;
    const boss = { orgId: ana.orgId, userId: ana.userId };
    const neighbour = { orgId: other.orgId, userId: other.userId };
    await using mine = await watch(ana.orgId, order_no);
    await using theirs = await watch(other.orgId, order_no);
    await orderChanged(boss, order_no); // starts the missing run
    await mine.waitForStepResult({ name: "look 2" });
    expect(await reminders(ana.orgId, order_no)).toMatchObject([{ kind: "waiting", days: 3, sent: 2 }]); // 5 days: the latest is day 3
    expect(await reminders(other.orgId, order_no)).toEqual([]);
    expect(await startReminders(boss, order_no)).toBe(false); // never a second one

    expect(await startReminders(neighbour, order_no)).toBe(true); // but the other company has its own
    await theirs.waitForStepResult({ name: "look 2" });
    expect(await reminders(other.orgId, order_no)).toMatchObject([{ kind: "waiting", days: 3, sent: 1 }]);

    await run(boss, (db) => cancelOrder(db, boss, order_no, "Not needed"));
    await orderChanged(boss, order_no);
    await expect(mine.waitForStatus("complete")).resolves.not.toThrow();
    expect((await (await env.ORDER_REMINDERS.get(orderRunName(neighbour, order_no))).status()).status).not.toBe("complete");
  });

  it("counts a late delivery from 9 in the morning where the company is", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query("SELECT order_no, to_char(expected_on, 'YYYY-MM-DD') AS due FROM purchase_orders WHERE org_id = $1 AND order_no LIKE '%DEM02'", [other.orgId]),
    );
    const order = await forTenant(other, (db) => waitingOrder(db, other.orgId, rows[0].order_no));
    expect(order).toMatchObject({ kind: "late", counted_from: rows[0].due, told: [] });
    expect(new Date(order!.from).toISOString()).toBe(`${rows[0].due}T04:00:00.000Z`); // Karachi is 5 hours ahead
  });
});

describe("through the tools", { timeout: 90_000 }, () => {
  it("raising an order starts its run", async () => {
    const client = await mcpClient(sana.accessToken);
    try {
      const raised = await client.callTool({ name: "create_purchase_order", arguments: { supplier: "Karachi Fasteners Co", items: [{ product: "ANC-M10", quantity: 50 }] } });
      expect(JSON.stringify(raised.content)).not.toContain("couldn't be set up");
      const run = await env.ORDER_REMINDERS.get(orderRunName(ana, (raised.structuredContent as { order_no: string }).order_no));
      expect(["queued", "running", "waiting"]).toContain((await run.status()).status);
    } finally {
      await client.close();
    }
  });

  it("a change wakes the run, and a repeated call that changes nothing doesn't", async () => {
    const boss = { orgId: other.orgId, userId: other.userId };
    // Within the limit, so it is approved at once.
    const { order_no } = await run(boss, (db) => createOrder(db, boss, { supplier: "Karachi Fasteners Co", items: [{ product: "ANC-M10", quantity: 50 }] }));
    await using spy = await watch(other.orgId, order_no);
    await startReminders(boss, order_no);
    await spy.waitForStepResult({ name: "look 1" });
    const client = await mcpClient(other.accessToken);
    try {
      const sent = { name: "mark_purchase_order_sent", arguments: { order_no } };
      expect((await client.callTool(sent)).isError).toBeFalsy();
      expect(await spy.waitForStepResult({ name: "look 2" })).toMatchObject({ do: "wait" });
      expect((await client.callTool(sent)).isError).toBeFalsy();
      const arrived = await client.callTool({ name: "receive_purchase_order", arguments: { order_no, delivery_ref: "DN-1" } });
      expect(arrived.isError, JSON.stringify(arrived.content)).toBeFalsy();
      // If the repeated call had woken it, look 3 would have found an order still on its way.
      expect(await spy.waitForStepResult({ name: "look 3" })).toEqual({ do: "stop" });
    } finally {
      await client.close();
    }
  });

  it("a delivery moved to a later day is counted from the new day", async () => {
    const order_no = await raise();
    const boss = { orgId: ana.orgId, userId: ana.userId };
    await run(boss, (db) => approveOrder(db, boss, order_no));
    await run(boss, (db) => markSent(db, boss, order_no));
    const before = await forTenant(boss, (db) => waitingOrder(db, ana.orgId, order_no));
    const later = new Date(before!.from + 10 * 86_400_000).toISOString().slice(0, 10);
    await run(boss, (db) => markSent(db, boss, order_no, later));
    expect(await forTenant(boss, (db) => waitingOrder(db, ana.orgId, order_no))).toMatchObject({ counted_from: later, told: [] });
  });
});
