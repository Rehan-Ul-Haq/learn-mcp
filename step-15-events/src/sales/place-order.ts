// Placing an order: the checks and the save that create_order has made since
// step 6, moved here in step 11 so submit_draft runs exactly the same logic.
// Neither tool has its own copy, so an order from a draft can never be
// checked less carefully than one made in a single call.
//
// The model sends names and quantities only (see src/sales/create-order.ts
// for what the database decides: the customer, prices and order number, all
// within the caller's company).

import type { TenantContext } from "../tenant/context";
import { DatabaseError } from "../db/client";
import { forTenant } from "../db/tenant";
import { publishEvents, recordOrderEvents } from "../events/outbox";
import { type CreatedOrder, insertOrder, newOrderNo, type OrderProblem } from "./create-order";

// Orders are dated in Pakistan time, where Stockroom's customers trade, so
// "today" doesn't flip a day early or late around midnight UTC. (Per-company
// settings, such as a time zone, come with per-company config in later steps.)
export const TIME_ZONE = "Asia/Karachi";
// How far back an order may be dated: enough to record last month's paper
// orders, not so far that a typo in the year slips through.
export const MAX_DAYS_BACK = 90;
// How many times to pick a new order number if one is already taken.
const ORDER_NO_ATTEMPTS = 3;

export interface PlaceOrderInput {
  customer: string;
  orderDate?: string; // YYYY-MM-DD; omitted means today
  items: { product: string; quantity: number }[];
}

// The saved order, or a message the model can act on. Nothing is saved when
// there is a message. A database failure is thrown as a DatabaseError, which
// the tools turn into an error result (databaseErrorResult).
export type PlaceOrderResult = { ok: true; order: CreatedOrder } | { ok: false; message: string };

export async function placeOrder(
  ctx: Pick<TenantContext, "orgId" | "userId" | "database">,
  { customer, orderDate: requestedDate, items }: PlaceOrderInput,
): Promise<PlaceOrderResult> {
  // Checks the schema can't express: the date window and repeated products.
  const today = todayIn(TIME_ZONE);
  const orderDate = requestedDate ?? today;
  if (orderDate > today) {
    return fail(`The order date ${orderDate} is in the future (today is ${today}). Use today or an earlier date.`);
  }
  const earliest = addDays(today, -MAX_DAYS_BACK);
  if (orderDate < earliest) {
    return fail(`The order date ${orderDate} is more than ${MAX_DAYS_BACK} days ago (the earliest allowed is ${earliest}). Check the year.`);
  }
  const repeated = repeatedProducts(items.map((item) => item.product));
  if (repeated.length > 0) {
    return fail(
      `Each product can appear only once; ${quoteList(repeated)} is listed more than once. Add the quantities together into one line.`,
    );
  }

  const input = { customer, orderDate, items };
  // Step 15: the tenant envelope every event carries. The request ID ties the
  // event to this call in the logs.
  const envelope = { orgId: ctx.orgId, userId: ctx.userId, requestId: crypto.randomUUID() };
  for (let attempt = 1; ; attempt++) {
    try {
      const result = await forTenant(
        ctx,
        async (db) => {
          const inserted = await insertOrder(db, ctx.orgId, newOrderNo(orderDate), input);
          if (!inserted.ok) return inserted;
          // Step 15: the order's events, in the SAME transaction (the
          // transactional outbox): they commit with the order or not at all.
          return { ...inserted, events: await recordOrderEvents(db, envelope, inserted.order) };
        },
        { write: true },
      );
      if (!result.ok) return fail(describeProblem(result.problem));
      // Committed: now hand the events to the queue. This never throws and
      // never waits for a client; a failed send is left for the relay.
      await publishEvents(result.events);
      return { ok: true, order: result.order };
    } catch (error) {
      // 23505: unique_violation. With names and lines checked above, the
      // only unique rule left to break is (org_id, order_no): the random
      // number was taken. Nothing was saved, so try a new number.
      if (error instanceof DatabaseError && error.code === "23505" && attempt < ORDER_NO_ATTEMPTS) continue;
      throw error;
    }
  }
}

function fail(message: string): PlaceOrderResult {
  return { ok: false, message };
}

export function describeProblem(problem: OrderProblem): string {
  switch (problem.kind) {
    case "unknown_customer":
      return (
        `Your company has no customer with the email or name "${problem.customer}". ` +
        "Check the spelling, or find the customer with list_orders. New customers can't be added here."
      );
    case "ambiguous_customer":
      return `More than one of your customers is called "${problem.customer}". Use the customer's email instead.`;
    case "unknown_products":
      return (
        `Your company has no product named ${quoteList(problem.products)}. ` +
        "Use exact product names, for example from get_sales_summary grouped by product."
      );
    case "ambiguous_products":
      return `More than one product matches ${quoteList(problem.products)} when capitals are ignored. Use the exact capitals.`;
  }
}

// "Today" as YYYY-MM-DD in a time zone. en-CA formats dates as YYYY-MM-DD.
export function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

export function addDays(isoDay: string, days: number): string {
  const date = new Date(`${isoDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Products named more than once, ignoring capitals (as the look-up does).
export function repeatedProducts(products: string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const product of products) {
    const key = product.toLowerCase();
    if (seen.has(key)) repeated.add(product);
    seen.add(key);
  }
  return [...repeated];
}

function quoteList(values: string[]): string {
  return values.map((v) => `"${v}"`).join(", ");
}
