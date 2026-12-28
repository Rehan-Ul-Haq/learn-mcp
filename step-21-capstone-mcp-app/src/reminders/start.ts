// Starting an order's run, and waking it when the order changes. The tools call
// these after the order is saved. A failure here never undoes the order: it is
// logged, and the person is told that nobody will be reminded.

import { env } from "cloudflare:workers";
import { withSpan } from "../observability/spans";
import { errorForLog } from "../security/log";
import type { TenantContext } from "../tenant/context";
import { orderRunName } from "../tenant/names";
import { ORDER_CHANGED, type ReminderParams } from "./params";

type Who = Pick<TenantContext, "orgId" | "userId">;

export async function startReminders(ctx: Who, orderNo: string): Promise<boolean> {
  const params: ReminderParams = { v: 1, tenant: { orgId: ctx.orgId, userId: ctx.userId, requestId: crypto.randomUUID() }, orderNo };
  try {
    await withSpan("workflow.create", { "stockroom.org_id": ctx.orgId }, () => env.ORDER_REMINDERS.create({ id: orderRunName(ctx, orderNo), params }));
    // The run has a trace of its own. Its later lines repeat this requestId.
    console.log({ event: "reminder.started", orgId: ctx.orgId, requestId: params.tenant.requestId, orderNo });
    return true;
  } catch (error) {
    console.error({ event: "reminder.start_failed", orgId: ctx.orgId, orderNo, ...errorForLog(error) });
    return false;
  }
}

// Wakes the run, so it counts from the new state. An order without one (starting
// it failed, or it came with the sample data) gets one now. Workflows refuses a
// second run with the same name, so there is never more than one.
export async function orderChanged(ctx: Who, orderNo: string): Promise<void> {
  try {
    await withSpan("workflow.send_event", { "stockroom.org_id": ctx.orgId }, async () => {
      const run = await env.ORDER_REMINDERS.get(orderRunName(ctx, orderNo));
      await run.sendEvent({ type: ORDER_CHANGED, payload: {} });
    });
  } catch {
    await startReminders(ctx, orderNo);
  }
}
