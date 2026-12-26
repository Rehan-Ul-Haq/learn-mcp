// The queue consumer: the Worker's queue() handler (src/index.ts) hands every
// batch from the two import queues here.
//
//   <worker>-order-imports      handleImportBatch: save the orders
//   <worker>-order-imports-dlq  handleDeadLetterBatch: give up on them, so
//                               the import still finishes
//
// Queues deliver AT LEAST ONCE: a message can arrive twice, even at the same
// time on two consumers. So for every order, one write transaction:
//   1. looks for the order's rows in order_import_rows: if any are there, an
//      earlier delivery already handled this order, and nothing is written;
//   2. saves the order (insertOrder, the same SQL as create_order) and
//      records its rows as done, or records them as failed with a reason.
// The order and its row records commit together or not at all. Two
// deliveries racing each other both pass step 1, but the primary key on
// (org_id, import_id, row_no) lets only one commit: the other gets a
// unique_violation, rolls back (its order too), and on its retry finds the
// rows recorded.
//
// The work runs long after the tool call that queued it, so nothing from that
// call is trusted (AGENTS.md, "Authority at run time"). Before EVERY order,
// the user's membership and role are read again from D1: a user removed from
// the company, or no longer an admin, stops the import there, and the rest
// of its rows are recorded as failed with the reason.

import { DatabaseError } from "../db/client";
import { planDropped } from "../billing/gate";
import { forTenant } from "../db/tenant";
import { publishEvents, type RecordedEvent, recordTargetCheck } from "../events/outbox";
import { insertOrder, MAX_QUANTITY, newOrderNo, type OrderProblem } from "../sales/create-order";
import { describeProblem, repeatedProducts, TIME_ZONE, todayIn } from "../sales/place-order";
import { loadCompanyDatabase, loadMembership } from "../tenant/context";
import { FIND_IMPORT_SQL, type ImportProblem, MARK_REFUSED_SQL, RECORDED_ROWS_SQL, recordRows } from "./store";
import { type ImportOrder, type ImportRow, type OrderImportMessage, orderImportMessageSchema, rowsOf } from "./messages";
import { type SpanAttributes, withSpan } from "../observability/spans";
import { namesFor } from "../names";

// The earliest order date an import accepts: years of history, but not a
// typo such as 0225-03-02.
export const EARLIEST_IMPORT_DATE = "2000-01-01";
// Wait before retrying a message after a database failure: 30 s, 60 s, 120 s.
const RETRY_BASE_SECONDS = 30;
// How many times to pick a new order number if one is already taken.
const ORDER_NO_ATTEMPTS = 3;
// How many deliveries a message gets before the dead-letter queue: the first
// one plus maxRetries (3, in cloudflare.config.ts).
export const DELIVERIES = 4;

type Tenant = { orgId: string; database: string };
type Outcome = "saved" | "failed" | "already_done" | "refused";

export async function handleQueueBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const { importQueue, importDeadLetters } = namesFor(env.WORKER_NAME);
  if (batch.queue === importQueue) return handleImportBatch(batch, env);
  if (batch.queue === importDeadLetters) return handleDeadLetterBatch(batch, env);
  // A queue this Worker doesn't consume: a configuration mistake. Retrying
  // can't help, so let the messages go to that queue's own dead-letter queue.
  console.error({ event: "queue.unknown", queue: batch.queue });
  batch.retryAll();
}

export async function handleImportBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  // One message at a time: each opens its own connections, and maxConcurrency
  // in cloudflare.config.ts already runs several batches side by side.
  for (const msg of batch.messages) {
    const parsed = orderImportMessageSchema.safeParse(msg.body);
    if (!parsed.success) {
      // A retry can't fix a malformed message. Log where it is, never its body.
      console.error({ event: "import.bad_message", id: msg.id, issues: parsed.error.issues.length });
      msg.ack();
      continue;
    }
    try {
      await withSpan("queue.process", aboutMessage("order-imports", msg, parsed.data), () => importMessage(parsed.data, env.AUTH_DB));
      msg.ack();
    } catch (error) {
      // The database didn't answer, or a bug. Try again later, waiting longer
      // each time; after the last try the message goes to the dead-letter queue.
      const delaySeconds = RETRY_BASE_SECONDS * 2 ** (msg.attempts - 1);
      console.warn({
        event: "import.retry",
        importId: parsed.data.importId,
        batchNo: parsed.data.batchNo,
        attempt: msg.attempts,
        delaySeconds,
        code: error instanceof DatabaseError ? error.code : "not_database",
      });
      msg.retry({ delaySeconds });
    }
  }
}

// Step 17: which message a span is about. A queue message starts a new trace,
// so the request ID is what leads back to the tool call that sent it.
function aboutMessage(queue: string, msg: Message<unknown>, { importId, batchNo, tenant }: OrderImportMessage): SpanAttributes {
  return {
    "messaging.destination.name": queue,
    "messaging.message.id": msg.id,
    "stockroom.attempt": msg.attempts,
    "stockroom.request_id": tenant.requestId,
    "stockroom.org_id": tenant.orgId,
    "stockroom.import_id": importId,
    "stockroom.batch_no": batchNo,
  };
}

// Handles one message. Returns what happened to each order, for logs and tests.
// Throws only when the work should be retried.
export async function importMessage(message: OrderImportMessage, authDb: D1Database): Promise<Outcome[]> {
  const log = { importId: message.importId, batchNo: message.batchNo, requestId: message.tenant.requestId };
  const outcomes: Outcome[] = [];

  for (const order of message.orders) {
    // 23505, unique_violation: another delivery recorded these rows first
    // (or, rarely, the random order number was taken). That transaction
    // rolled back, so go through EVERY step again, checks included: the next
    // pass finds the rows recorded, or saves the order with a new number.
    let outcome: OrderOutcome | "clash" = "clash";
    for (let attempt = 1; outcome === "clash" && attempt <= ORDER_NO_ATTEMPTS; attempt++) {
      outcome = await handleOrder(message, order, authDb).catch((error: unknown) => {
        if (error instanceof DatabaseError && error.code === "23505") return "clash" as const;
        throw error;
      });
    }
    // Still clashing: let the queue retry the whole message later. Orders
    // already saved from it are skipped then, because their rows are recorded.
    if (outcome === "clash") throw new DatabaseError("The order could not be saved after several tries.", "23505");

    if (outcome.kind === "mismatch") {
      // Not this company's import, or not this user's: a forged or broken
      // message. Nothing was written. Log it for the audit trail and drop it.
      console.error({ event: "import.tenant_mismatch", ...log, orgId: message.tenant.orgId });
      return outcomes;
    }
    outcomes.push(outcome.kind);
    if (outcome.kind === "refused") console.warn({ event: "import.refused", ...log, reason: outcome.reason });
  }
  console.log({ event: "import.batch_done", ...log, outcomes });
  return outcomes;
}

type OrderOutcome = { kind: Exclude<Outcome, "refused"> | "mismatch" } | { kind: "refused"; reason: string };

// One order, in one write transaction, with every check right before it.
async function handleOrder(message: OrderImportMessage, order: ImportOrder, authDb: D1Database): Promise<OrderOutcome> {
  const { orgId, userId } = message.tenant;
  // Authority at run time: the user's membership and role NOW, from D1.
  const membership = await loadMembership(authDb, orgId, userId);
  const tenant: Tenant = { orgId, database: membership?.database ?? (await loadCompanyDatabase(authDb, orgId)) };
  const refusal =
    membership === null
      ? "the user who started it is no longer a member of the company"
      : membership.role !== "admin"
        ? "the user who started it is no longer a company admin"
        : // Step 20: and the company still on the plan it was started on.
          await planDropped(orgId, message.planRank);

  // Step 15: a crossed monthly target found while saving this order, sent
  // only once the transaction has committed.
  const events: RecordedEvent[] = [];
  const outcome = await forTenant(
    tenant,
    async (db): Promise<OrderOutcome> => {
      // The import must belong to this company AND this user. Row-level
      // security hides other companies' imports, so an envelope naming
      // another company's import finds nothing here and writes nothing.
      const found = await db.query<{ started_by: string; status: string; status_reason: string | null }>(FIND_IMPORT_SQL, [
        orgId,
        message.importId,
      ]);
      const imported = found.rows[0];
      if (!imported || imported.started_by !== userId) return { kind: "mismatch" };

      // Idempotency: any of this order's rows already recorded means an
      // earlier delivery handled the order.
      const rowNos = order.rows.map((row) => row.rowNo);
      const recorded = await db.query(RECORDED_ROWS_SQL, [orgId, message.importId, rowNos]);
      if (recorded.rows.length > 0) return { kind: "already_done" };

      const record = { orgId, importId: message.importId, orderRef: order.orderRef, rows: order.rows };
      // A refused import stays refused; one whose sending failed is never
      // saved at all (the user imports the CSV again).
      const earlier =
        imported.status === "queued"
          ? null
          : (imported.status_reason ?? "the import was stopped").replace(/^Stopped: /, "").replace(/\.$/, "");
      const stopReason = refusal ?? earlier;
      if (stopReason) {
        await db.query(MARK_REFUSED_SQL, [orgId, message.importId, `Stopped: ${stopReason}.`]);
        await recordRows(db, record, { status: "failed", problem: "refused", reason: `Not imported: ${stopReason}.` }, { ifNew: true });
        return { kind: "refused", reason: stopReason };
      }

      const problem = checkOrderProblem(order);
      if (problem) {
        await recordRows(db, record, { status: "failed", ...problem });
        return { kind: "failed" };
      }
      const saved = await saveOrder(db, orgId, order, record);
      // Step 15: imported orders count toward the monthly target, so check it
      // in the same transaction. They send no order.created: one import can
      // hold hundreds of orders, and an event per row would flood a client.
      if (saved === "saved") {
        const reached = await recordTargetCheck(db, message.tenant, order.rows[0].orderDate);
        if (reached) events.push(reached);
      }
      return { kind: saved };
    },
    { write: true },
  );
  await publishEvents(events);
  return outcome;
}

async function saveOrder(
  db: Parameters<typeof insertOrder>[0],
  orgId: string,
  order: ImportOrder,
  record: Parameters<typeof recordRows>[1],
): Promise<"saved" | "failed"> {
  const first = order.rows[0];
  const result = await insertOrder(db, orgId, newOrderNo(first.orderDate), {
    customer: first.customer,
    orderDate: first.orderDate,
    items: order.rows.map((row) => ({ product: row.product, quantity: Number(row.quantity) })),
  });
  if (!result.ok) {
    await recordRows(db, record, {
      status: "failed",
      problem: INSERT_PROBLEMS[result.problem.kind],
      reason: `Order ${order.orderRef}: ${describeProblem(result.problem)}`,
    });
    return "failed";
  }
  await recordRows(db, record, { status: "done", orderNo: result.order.order_no });
  return "saved";
}

// insertOrder's problems (unknown customer, ...) as import problem kinds.
const INSERT_PROBLEMS: Record<OrderProblem["kind"], ImportProblem> = {
  unknown_customer: "unknown_customer",
  ambiguous_customer: "ambiguous_customer",
  unknown_products: "unknown_product",
  ambiguous_products: "ambiguous_product",
};

export interface OrderCheckProblem {
  problem: ImportProblem; // the kind, to count failures by
  reason: string; // the full sentence, naming the order and row, for the user
}

// The checks the CSV's shape can't show, for one order. A problem fails the
// whole order (all its rows), so an order is never saved with lines missing.
export function checkOrderProblem(order: ImportOrder): OrderCheckProblem | null {
  const prefix = `Order ${order.orderRef} not imported`;
  const first = order.rows[0];
  const today = todayIn(TIME_ZONE);
  for (const row of order.rows) {
    const found = checkRow(row, today);
    if (found) return { problem: found.problem, reason: `${prefix}: row ${row.rowNo} ${found.text}.` };
  }
  const otherDate = order.rows.find((row) => row.orderDate !== first.orderDate);
  if (otherDate) {
    return {
      problem: "mixed_order",
      reason: `${prefix}: row ${otherDate.rowNo} has date ${otherDate.orderDate}, but row ${first.rowNo} has ${first.orderDate}. Every line of an order needs the same date.`,
    };
  }
  const otherCustomer = order.rows.find((row) => row.customer.toLowerCase() !== first.customer.toLowerCase());
  if (otherCustomer) {
    return {
      problem: "mixed_order",
      reason: `${prefix}: row ${otherCustomer.rowNo} names a different customer than row ${first.rowNo}. Every line of an order needs the same customer.`,
    };
  }
  const repeated = repeatedProducts(order.rows.map((row) => row.product));
  if (repeated.length > 0) {
    return {
      problem: "repeated_product",
      reason: `${prefix}: product "${repeated[0]}" appears on more than one line. Put its quantities together on one line.`,
    };
  }
  return null;
}

// The same check, as just the sentence (null when the order is fine).
export function checkOrder(order: ImportOrder): string | null {
  return checkOrderProblem(order)?.reason ?? null;
}

function checkRow(row: ImportRow, today: string): { problem: ImportProblem; text: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(row.orderDate) || Number.isNaN(Date.parse(`${row.orderDate}T00:00:00Z`)) || !isRealDay(row.orderDate)) {
    return { problem: "bad_date", text: `has order_date "${row.orderDate}", which isn't a date written as YYYY-MM-DD` };
  }
  if (row.orderDate > today) {
    return { problem: "future_date", text: `has order_date ${row.orderDate}, which is in the future (today is ${today})` };
  }
  if (row.orderDate < EARLIEST_IMPORT_DATE) {
    return { problem: "too_old", text: `has order_date ${row.orderDate}, before ${EARLIEST_IMPORT_DATE}: check the year` };
  }
  if (row.customer === "") return { problem: "missing_field", text: "has no customer" };
  if (row.product === "") return { problem: "missing_field", text: "has no product" };
  if (!/^\d+$/.test(row.quantity) || Number(row.quantity) < 1 || Number(row.quantity) > MAX_QUANTITY) {
    return { problem: "bad_quantity", text: `has quantity "${row.quantity}", which isn't a whole number from 1 to ${MAX_QUANTITY}` };
  }
  return null;
}

// 2025-02-30 parses in JavaScript (as March 2); a real day survives a round trip.
function isRealDay(isoDay: string): boolean {
  return new Date(`${isoDay}T00:00:00Z`).toISOString().slice(0, 10) === isoDay;
}

// The dead-letter queue: messages that failed every delivery. Nothing more
// will be tried, so record each of their rows that isn't recorded yet as
// failed, with a reason the user can act on. The import then finishes
// instead of waiting forever (a dead-letter queue with no consumer keeps its
// messages until they expire, 24 hours on the Free plan, then deletes them).
// This acts for no user: it only records a failure, never saves an order.
// Step 16: so it runs under its own service identity, named in every log
// line (book lesson 20.14), with the least it needs: it marks one import's
// rows as failed, as that import's company, through forTenant (row-level
// security holds), and only if the import really was started by the user the
// message names.
export const IMPORT_DEAD_LETTER_IDENTITY = "service:import-dead-letters";

export async function handleDeadLetterBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const msg of batch.messages) {
    const parsed = orderImportMessageSchema.safeParse(msg.body);
    if (!parsed.success) {
      console.error({ event: "import.dead_letter_bad_message", actor: IMPORT_DEAD_LETTER_IDENTITY, id: msg.id });
      msg.ack();
      continue;
    }
    try {
      await withSpan("queue.process", aboutMessage("order-imports-dlq", msg, parsed.data), () => recordDeadLetter(parsed.data, env.AUTH_DB));
      msg.ack();
    } catch (error) {
      console.warn({
        event: "import.dead_letter_retry",
        actor: IMPORT_DEAD_LETTER_IDENTITY,
        importId: parsed.data.importId,
        code: error instanceof DatabaseError ? error.code : "not_database",
      });
      msg.retry({ delaySeconds: RETRY_BASE_SECONDS });
    }
  }
}

export async function recordDeadLetter(message: OrderImportMessage, authDb: D1Database): Promise<"recorded" | "mismatch"> {
  const { orgId } = message.tenant;
  const database = await loadCompanyDatabase(authDb, orgId);
  const result = await forTenant(
    { orgId, database },
    async (db) => {
      const found = await db.query<{ started_by: string }>(FIND_IMPORT_SQL, [orgId, message.importId]);
      if (found.rows[0]?.started_by !== message.tenant.userId) return "mismatch" as const;
      const reason =
        `Not imported: the server couldn't process this row after ${DELIVERIES} tries (usually the database was ` +
        "unavailable). Import this row again.";
      for (const order of message.orders) {
        await recordRows(
          db,
          { orgId, importId: message.importId, orderRef: order.orderRef, rows: order.rows },
          { status: "failed", problem: "dead_letter", reason },
          { ifNew: true },
        );
      }
      return "recorded" as const;
    },
    { write: true },
  );
  const actor = IMPORT_DEAD_LETTER_IDENTITY;
  if (result === "mismatch") console.error({ event: "import.dead_letter_tenant_mismatch", actor, importId: message.importId, orgId });
  else console.warn({ event: "import.dead_lettered", actor, importId: message.importId, batchNo: message.batchNo, rows: rowsOf(message).length });
  return result;
}
