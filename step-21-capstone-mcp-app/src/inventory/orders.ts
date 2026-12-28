// Purchase orders: raising them, moving them on, and booking in what arrives.
//
// The model sends names and quantities only. What matters for the money is
// decided here, from the database: which supplier and products are meant, what
// each costs, and whether a manager has to say yes.
//
// Every change starts by locking the order (or, for a new one, its supplier),
// then looks at its status again. So two people acting on one order at the same
// moment take turns, and the second sees what the first did.

import type { DbClient } from "../db/client";
import { type CompanySettings, settingsIn } from "../tenant/settings";
import type { ORDER_STATUSES, OrderRow, PurchaseOrder } from "../widgets/contracts";
import { addDays, containsPattern, dayIn, daysBetween, done, findProducts, lockProducts, type Outcome, problem } from "./shared";
import { noSupplier } from "./products";

export interface Actor {
  orgId: string;
  userId: string;
}
export type Status = (typeof ORDER_STATUSES)[number];
export const STATUS_WORDS: Record<Status, string> = {
  awaiting_approval: "waiting for a manager's approval",
  approved: "approved, not sent yet",
  sent: "sent to the supplier",
  received: "received in full",
  cancelled: "cancelled",
};

const noOrder = (orderNo: string) => problem(`Your company has no purchase order ${orderNo}. Use list_purchase_orders to find it.`);

// PO-<yymmdd>-<5 random characters>. Random, so a number says nothing about how
// many orders there are, and nobody can guess another one.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // no I, L, O or U: easy to read aloud
export function newOrderNo(day: string): string {
  const random = crypto.getRandomValues(new Uint8Array(5));
  return `PO-${day.slice(2).replaceAll("-", "")}-${Array.from(random, (byte) => ALPHABET[byte % 32]).join("")}`;
}

// ---- Raising one -----------------------------------------------------------

const cents = (amount: number | string) => Math.round(Number(amount) * 100);

// How large an order to this supplier may still be today without a manager.
// Everything they were already ordered today without one counts too, so splitting
// a large order into small ones doesn't avoid the limit.
export async function approvedAtOnceUpTo(db: DbClient, orgId: string, supplierId: string, settings: CompanySettings): Promise<number> {
  if (settings.approval_limit <= 0) return 0;
  const { rows } = await db.query<{ total: number }>(
    `SELECT coalesce(sum(l.quantity * l.unit_cost), 0)::float8 AS total
       FROM purchase_orders AS o
       JOIN purchase_order_lines AS l ON l.org_id = o.org_id AND l.order_id = o.order_id
      WHERE o.org_id = $1 AND o.supplier_id = $2 AND o.raised_on = $3::date AND o.approval = 'within_limit'`,
    [orgId, supplierId, dayIn(settings.time_zone)],
  );
  return Math.max(cents(settings.approval_limit) - cents(rows[0].total), 0) / 100;
}

export interface NewOrder {
  supplier: string;
  items: { product: string; quantity: number }[];
  notes?: string;
}

export async function createOrder(db: DbClient, who: Actor, input: NewOrder): Promise<Outcome<{ order_no: string }>> {
  // Locked, so two small orders to one supplier at the same moment are added up
  // one after the other, and can't both slip under the limit.
  const suppliers = await db.query<{ id: string; name: string }>(
    `SELECT supplier_id::text AS id, name FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2) FOR NO KEY UPDATE`,
    [who.orgId, input.supplier],
  );
  const supplier = suppliers.rows[0];
  if (!supplier) return noSupplier(input.supplier);

  const found = await findProducts(db, who.orgId, input.items.map((item) => item.product));
  if (!found.ok) return found;
  const prices = await db.query<{ id: string; unit_cost: string; min_order: number }>(
    `SELECT product_id::text AS id, unit_cost::text AS unit_cost, min_order
       FROM supplier_products WHERE org_id = $1 AND supplier_id = $2 AND product_id = ANY($3::bigint[])`,
    [who.orgId, supplier.id, found.value.map((p) => p.id)],
  );
  const priceOf = new Map(prices.rows.map((row) => [row.id, row]));
  const notSold = found.value.filter((p) => !priceOf.has(p.id));
  if (notSold.length > 0) {
    return problem(
      `${supplier.name} has no price for ${notSold.map((p) => p.code).join(", ")}. get_product shows who sells it; a manager can add a price with save_product.`,
    );
  }
  const tooFew = found.value.filter((p, i) => input.items[i].quantity < priceOf.get(p.id)!.min_order);
  if (tooFew.length > 0) {
    return problem(`${supplier.name} sells at least ${tooFew.map((p) => `${priceOf.get(p.id)!.min_order} of ${p.code}`).join(", ")} at a time. Raise the quantity.`);
  }

  const settings = await settingsIn(db, who.orgId);
  const today = dayIn(settings.time_zone);
  const total = found.value.reduce((sum, p, i) => sum + cents(priceOf.get(p.id)!.unit_cost) * input.items[i].quantity, 0);
  const withinLimit = settings.approval_limit > 0 && total <= cents(await approvedAtOnceUpTo(db, who.orgId, supplier.id, settings));

  const orderNo = newOrderNo(today);
  const order = await db.query<{ id: string }>(
    `INSERT INTO purchase_orders (org_id, order_no, supplier_id, notes, raised_by, raised_on, status, approval, approved_at)
     VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, CASE WHEN $8::text IS NULL THEN NULL ELSE now() END)
     RETURNING order_id::text AS id`,
    [who.orgId, orderNo, supplier.id, input.notes ?? null, who.userId, today, withinLimit ? "approved" : "awaiting_approval", withinLimit ? "within_limit" : null],
  );
  // The cost is read again inside the INSERT, so what is saved is what the
  // supplier charges at this moment, in this transaction.
  await db.query(
    `INSERT INTO purchase_order_lines (org_id, order_id, line_no, product_id, quantity, unit_cost)
     SELECT $1::text, $2::bigint, item.n, item.product_id, item.quantity, sp.unit_cost
       FROM unnest($4::bigint[], $5::int[]) WITH ORDINALITY AS item(product_id, quantity, n)
       JOIN supplier_products AS sp ON sp.org_id = $1 AND sp.supplier_id = $3::bigint AND sp.product_id = item.product_id`,
    [who.orgId, order.rows[0].id, supplier.id, found.value.map((p) => p.id), input.items.map((item) => item.quantity)],
  );
  return done({ order_no: orderNo });
}

// ---- Moving one on ---------------------------------------------------------

interface Locked {
  id: string;
  status: Status;
  lead_time_days: number;
  time_zone: string;
}

async function lockOrder(db: DbClient, orgId: string, orderNo: string): Promise<Locked | null> {
  const { rows } = await db.query<Omit<Locked, "time_zone">>(
    `SELECT o.order_id::text AS id, o.status, s.lead_time_days
       FROM purchase_orders AS o JOIN suppliers AS s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
      WHERE o.org_id = $1 AND o.order_no = $2 FOR NO KEY UPDATE OF o`,
    [orgId, orderNo],
  );
  return rows[0] ? { ...rows[0], time_zone: (await settingsIn(db, orgId)).time_zone } : null;
}

// Each answers { changed: false } when the order was already there, so a call
// that is sent twice does its work once and isn't an error.
export type Step = Outcome<{ changed: boolean }>;

export async function approveOrder(db: DbClient, who: Actor, orderNo: string): Promise<Step> {
  const order = await lockOrder(db, who.orgId, orderNo);
  if (!order) return noOrder(orderNo);
  if (order.status === "cancelled") return problem(`${orderNo} was cancelled, so it can't be approved. Raise a new order.`);
  if (order.status !== "awaiting_approval") return done({ changed: false });
  await db.query(
    `UPDATE purchase_orders SET status = 'approved', approval = 'manager', approved_by = $3, approved_at = now() WHERE org_id = $1 AND order_id = $2`,
    [who.orgId, order.id, who.userId],
  );
  return done({ changed: true });
}

export async function cancelOrder(db: DbClient, who: Actor, orderNo: string, reason: string): Promise<Step> {
  const order = await lockOrder(db, who.orgId, orderNo);
  if (!order) return noOrder(orderNo);
  if (order.status === "cancelled") return done({ changed: false });
  if (order.status === "received") return problem(`Everything on ${orderNo} has already arrived, so there is nothing left to cancel.`);
  await db.query(
    `UPDATE purchase_orders SET status = 'cancelled', cancelled_by = $3, cancelled_at = now(), cancel_reason = $4 WHERE org_id = $1 AND order_id = $2`,
    [who.orgId, order.id, who.userId, reason],
  );
  return done({ changed: true });
}

// Staff send the order themselves, by phone, WhatsApp or email, and record it
// here. Called again with a date, it moves the date the delivery is expected.
export async function markSent(db: DbClient, who: Actor, orderNo: string, expectedOn?: string): Promise<Step> {
  const order = await lockOrder(db, who.orgId, orderNo);
  if (!order) return noOrder(orderNo);
  const today = dayIn(order.time_zone);
  if (order.status === "awaiting_approval") return problem(`${orderNo} is still waiting for a manager's approval, so it can't be sent yet.`);
  if (order.status === "cancelled") return problem(`${orderNo} was cancelled, so don't send it.`);
  if (order.status === "received") return done({ changed: false });
  if (expectedOn !== undefined && expectedOn < today) return problem(`The expected delivery day (${expectedOn}) has already passed. Today is ${today}.`);
  if (order.status === "sent") {
    if (expectedOn === undefined) return done({ changed: false });
    const moved = await db.query(
      `UPDATE purchase_orders SET expected_on = $3::date WHERE org_id = $1 AND order_id = $2 AND expected_on <> $3::date`,
      [who.orgId, order.id, expectedOn],
    );
    return done({ changed: moved.rowCount === 1 });
  }
  await db.query(
    `UPDATE purchase_orders SET status = 'sent', sent_by = $3, sent_at = now(), expected_on = $4::date WHERE org_id = $1 AND order_id = $2`,
    [who.orgId, order.id, who.userId, expectedOn ?? addDays(today, order.lead_time_days)],
  );
  return done({ changed: true });
}

// ---- Booking in a delivery -------------------------------------------------

export interface Delivery {
  delivery_ref: string;
  items?: { product: string; quantity: number }[]; // left out: everything still to come
}

export async function receiveOrder(db: DbClient, who: Actor, orderNo: string, delivery: Delivery): Promise<Step> {
  const order = await lockOrder(db, who.orgId, orderNo);
  if (!order) return noOrder(orderNo);
  const { rows: lines } = await db.query<{ line_no: number; product_id: string; code: string; open: number; here: number }>(
    `SELECT l.line_no, l.product_id::text AS product_id, p.code,
            (l.quantity - coalesce(sum(m.quantity), 0))::int AS open,
            coalesce(sum(m.quantity) FILTER (WHERE m.delivery_ref = $3), 0)::int AS here
       FROM purchase_order_lines AS l
       JOIN products AS p ON p.org_id = l.org_id AND p.product_id = l.product_id
       LEFT JOIN stock_movements AS m ON m.org_id = l.org_id AND m.order_id = l.order_id AND m.line_no = l.line_no
      WHERE l.org_id = $1 AND l.order_id = $2
      GROUP BY l.org_id, l.order_id, l.line_no, p.code ORDER BY l.line_no`,
    [who.orgId, order.id, delivery.delivery_ref],
  );

  let wanted: { line_no: number; product_id: string; code: string; quantity: number; open: number; here: number }[];
  if (delivery.items === undefined) {
    wanted = lines.filter((line) => line.open > 0).map((line) => ({ ...line, quantity: line.open }));
  } else {
    const found = await findProducts(db, who.orgId, delivery.items.map((item) => item.product));
    if (!found.ok) return found;
    const notOrdered = found.value.filter((p) => !lines.some((line) => line.product_id === p.id));
    if (notOrdered.length > 0) return problem(`${notOrdered.map((p) => p.code).join(", ")} isn't on ${orderNo}. Check the delivery note against the order.`);
    wanted = found.value.map((p, i) => ({ ...lines.find((line) => line.product_id === p.id)!, quantity: delivery.items![i].quantity }));
  }

  // This delivery note was booked in before. The same again changes nothing;
  // different quantities under one number are a mistake somebody must look at.
  if (lines.some((line) => line.here > 0)) {
    const same = delivery.items === undefined || (wanted.every((w) => w.here === w.quantity) && lines.filter((l) => l.here > 0).length === wanted.length);
    if (same) return done({ changed: false });
    return problem(`Delivery ${delivery.delivery_ref} is already booked in for ${orderNo}, with other quantities. Check the number on the note.`);
  }
  if (order.status === "awaiting_approval" || order.status === "approved") {
    return problem(`${orderNo} isn't marked as sent (it is ${STATUS_WORDS[order.status]}). Once it is approved, use mark_purchase_order_sent, then book the delivery in.`);
  }
  if (order.status === "cancelled") return problem(`${orderNo} was cancelled. Ask a manager before accepting this delivery.`);
  if (order.status === "received") return problem(`Everything on ${orderNo} has already arrived.`);
  const tooMany = wanted.filter((w) => w.quantity > w.open);
  if (tooMany.length > 0) {
    return problem(
      `That is more than was ordered: ${tooMany.map((w) => `${w.code} has ${w.open} still to come, not ${w.quantity}`).join("; ")}. Book in at most what was ordered.`,
    );
  }

  await lockProducts(db, who.orgId, wanted.map((w) => w.product_id));
  await db.query(
    `INSERT INTO stock_movements (org_id, product_id, kind, quantity, moved_by, order_id, line_no, delivery_ref)
     SELECT $1::text, d.product_id, 'received', d.quantity, $2, $3::bigint, d.line_no, $4
       FROM unnest($5::bigint[], $6::int[], $7::smallint[]) AS d(product_id, quantity, line_no)`,
    [who.orgId, who.userId, order.id, delivery.delivery_ref, wanted.map((w) => w.product_id), wanted.map((w) => w.quantity), wanted.map((w) => w.line_no)],
  );
  const left = lines.reduce((sum, line) => sum + line.open, 0) - wanted.reduce((sum, w) => sum + w.quantity, 0);
  if (left === 0) {
    await db.query(`UPDATE purchase_orders SET status = 'received', received_at = now() WHERE org_id = $1 AND order_id = $2`, [who.orgId, order.id]);
  }
  return done({ changed: true });
}

// ---- Reading them ----------------------------------------------------------

export interface OrderFilter {
  status: Status | "open" | "late" | "all";
  supplier?: string;
  product?: string;
  after?: { day: string; no: string };
  limit: number;
}

// raised_by comes back as a user ID, for the tool to turn into a name.
export async function listOrders(db: DbClient, orgId: string, filter: OrderFilter): Promise<{ rows: OrderRow[]; more: boolean; currency: string }> {
  const settings = await settingsIn(db, orgId);
  const today = dayIn(settings.time_zone);
  const { rows } = await db.query<OrderRow>(
    `SELECT o.order_no, s.name AS supplier, o.status, to_char(o.raised_on, 'YYYY-MM-DD') AS raised_on, o.raised_by,
            to_char(o.expected_on, 'YYYY-MM-DD') AS expected_on,
            (o.status = 'sent' AND o.expected_on < $2::date) AS late,
            CASE WHEN o.status = 'awaiting_approval' THEN $2::date - o.raised_on END AS days_waiting,
            count(*)::int AS lines, sum(l.quantity * l.unit_cost)::float8 AS total,
            sum(l.quantity)::int AS units_ordered,
            (SELECT coalesce(sum(m.quantity), 0)::int FROM stock_movements AS m WHERE m.org_id = o.org_id AND m.order_id = o.order_id) AS units_received
       FROM purchase_orders AS o
       JOIN suppliers AS s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
       JOIN purchase_order_lines AS l ON l.org_id = o.org_id AND l.order_id = o.order_id
      WHERE o.org_id = $1
        AND CASE $3::text WHEN 'all' THEN true
                          WHEN 'open' THEN o.status IN ('awaiting_approval', 'approved', 'sent')
                          WHEN 'late' THEN o.status = 'sent' AND o.expected_on < $2::date
                          ELSE o.status = $3 END
        AND ($4::text IS NULL OR s.name ILIKE $4)
        AND ($5::text IS NULL OR EXISTS (
              SELECT 1 FROM purchase_order_lines AS x JOIN products AS p ON p.org_id = x.org_id AND p.product_id = x.product_id
               WHERE x.org_id = o.org_id AND x.order_id = o.order_id AND (p.code ILIKE $5 OR p.name ILIKE $5)))
        AND ($6::date IS NULL OR (o.raised_on, o.order_no) < ($6::date, $7::text))
      GROUP BY o.org_id, o.order_id, s.name
      ORDER BY o.raised_on DESC, o.order_no DESC LIMIT $8`,
    [
      orgId,
      today,
      filter.status,
      filter.supplier ? containsPattern(filter.supplier) : null,
      filter.product ? containsPattern(filter.product) : null,
      filter.after?.day ?? null,
      filter.after?.no ?? null,
      filter.limit + 1,
    ],
  );
  return { rows: rows.slice(0, filter.limit), more: rows.length > filter.limit, currency: settings.currency };
}

interface Header {
  id: string;
  order_no: string;
  status: Status;
  notes: string | null;
  supplier: string;
  email: string | null;
  phone: string | null;
  payment_terms: string | null;
  lead_time_days: number;
  raised_by: string;
  raised_on: string;
  approval: "within_limit" | "manager" | null;
  approved_by: string | null;
  approved_at: Date | null;
  sent_by: string | null;
  sent_at: Date | null;
  expected_on: string | null;
  received_at: Date | null;
  cancelled_by: string | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
}

// The whole order. People are user IDs here; the tool shows their names.
export async function readOrder(db: DbClient, orgId: string, orderNo: string): Promise<Outcome<PurchaseOrder>> {
  const { rows } = await db.query<Header>(
    `SELECT o.order_id::text AS id, o.order_no, o.status, o.notes, s.name AS supplier, s.email, s.phone, s.payment_terms, s.lead_time_days,
            o.raised_by, to_char(o.raised_on, 'YYYY-MM-DD') AS raised_on, o.approval, o.approved_by, o.approved_at, o.sent_by, o.sent_at,
            to_char(o.expected_on, 'YYYY-MM-DD') AS expected_on, o.received_at, o.cancelled_by, o.cancelled_at, o.cancel_reason
       FROM purchase_orders AS o JOIN suppliers AS s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
      WHERE o.org_id = $1 AND o.order_no = $2`,
    [orgId, orderNo],
  );
  const order = rows[0];
  if (!order) return noOrder(orderNo);
  const settings = await settingsIn(db, orgId);
  const lines = await db.query<PurchaseOrder["lines"][number]>(
    `SELECT p.code, p.name, p.unit, sp.supplier_code, l.quantity, l.unit_cost::float8 AS unit_cost, (l.quantity * l.unit_cost)::float8 AS line_total,
            coalesce(sum(m.quantity), 0)::int AS received
       FROM purchase_order_lines AS l
       JOIN purchase_orders AS o ON o.org_id = l.org_id AND o.order_id = l.order_id
       JOIN products AS p ON p.org_id = l.org_id AND p.product_id = l.product_id
       LEFT JOIN supplier_products AS sp ON sp.org_id = l.org_id AND sp.supplier_id = o.supplier_id AND sp.product_id = l.product_id
       LEFT JOIN stock_movements AS m ON m.org_id = l.org_id AND m.order_id = l.order_id AND m.line_no = l.line_no
      WHERE l.org_id = $1 AND l.order_id = $2
      GROUP BY l.org_id, l.order_id, l.line_no, p.code, p.name, p.unit, sp.supplier_code ORDER BY l.line_no`,
    [orgId, order.id],
  );

  const reminders = await db.query<{ at: Date; kind: "waiting" | "unsent" | "late"; days: number; result: string; sent: number }>(
    `SELECT reminded_at AS at, kind, days, result, sent FROM order_reminders WHERE org_id = $1 AND order_id = $2 ORDER BY reminded_at`,
    [orgId, order.id],
  );

  const today = dayIn(settings.time_zone);
  const day = (at: Date | null) => (at === null ? null : dayIn(settings.time_zone, at));
  const late = order.status === "sent" && order.expected_on !== null && order.expected_on < today;
  return done({
    order_no: order.order_no,
    status: order.status,
    late,
    supplier: { name: order.supplier, email: order.email, phone: order.phone, payment_terms: order.payment_terms, lead_time_days: order.lead_time_days },
    lines: lines.rows,
    currency: settings.currency,
    total: Math.round(lines.rows.reduce((sum, line) => sum + line.line_total * 100, 0)) / 100,
    notes: order.notes,
    raised_by: order.raised_by,
    raised_on: order.raised_on,
    approval: order.approval,
    approved_by: order.approved_by,
    approved_on: day(order.approved_at),
    sent_by: order.sent_by,
    sent_on: day(order.sent_at),
    expected_on: order.expected_on,
    received_on: day(order.received_at),
    cancelled_by: order.cancelled_by,
    cancelled_on: day(order.cancelled_at),
    cancel_reason: order.cancel_reason,
    reminders: reminders.rows.map(({ at, kind, days, result, sent }) => ({
      on: dayIn(settings.time_zone, at),
      about: REMINDED_ABOUT[kind](days),
      result: result === "sent" ? `emailed ${sent} manager(s)` : result === "partly" ? `emailed ${sent} manager(s), but not all of them` : REMINDER_FAILED[result],
    })),
    next_step: nextStep(order, today, late, lines.rows.some((line) => line.received > 0)),
  });
}

const REMINDED_ABOUT = {
  waiting: (days: number) => `waiting ${days} day(s) for approval`,
  unsent: (days: number) => `approved ${days} day(s) ago but not sent`,
  late: (days: number) => `${days} day(s) late`,
};
const REMINDER_FAILED: Record<string, string> = {
  failed: "the email couldn't be sent",
  nobody: "there was no manager to email",
  email_off: "shown in the app only, because email is switched off",
  over_limit: "not emailed, because the company had too many reminders that day",
};

function nextStep(order: Header, today: string, late: boolean, some: boolean): string {
  switch (order.status) {
    case "awaiting_approval": {
      const days = daysBetween(order.raised_on, today);
      return `A manager has to approve it${days > 0 ? `; it has waited ${days} day(s)` : ""}.`;
    }
    case "approved":
      return "Send it to the supplier (its text is below), then mark it as sent.";
    case "sent":
      if (late) return `Ask the supplier where it is: it was due on ${order.expected_on}, ${daysBetween(order.expected_on!, today)} day(s) ago.`;
      return `${some ? "Part of it has arrived. Wait for the rest" : "Wait for the delivery"}, due on ${order.expected_on}, then book it in.`;
    case "received":
      return "Nothing: everything has arrived.";
    case "cancelled":
      return "Nothing: it was cancelled.";
  }
}
