// One run for each purchase order, from the moment it is raised until everything
// has arrived or it is cancelled. The run looks at the order, emails the company's
// managers if it has waited too long, then sleeps until the next reminder is due.
//
//   look N          read the order and its reminders, and decide what is next
//   email N.i       one email to one manager, if they still are one
//   record N        write the reminder down, for the order card and dashboard
//   wait N          until the next reminder is due, or the order changes
//
// Without a sending domain, email is off: the run does the same, sends nothing,
// and records the reminder for the order card and dashboard.
//
// Cloudflare saves what each finished step returns. After a crash or a deploy the
// run starts again from the top, and finished steps give back their saved result.
// So reading, sending and writing happen only inside steps, and the names of the
// steps depend only on earlier results.
//
// A run never changes an order. It acts for nobody, so it has no rights to lose:
// what it does re-read, right before every email, is whether the order still
// waits and whether the person is still a manager of that company.

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { managerEmail, managersOf } from "../auth/members";
import { forTenant } from "../db/tenant";
import { errorForLog } from "../security/log";
import { mailOf, sendReminder } from "./email";
import { ORDER_CHANGED, type ReminderParams, reminderParamsSchema } from "./params";
import { type Kind, nextStep } from "./schedule";
import { DAILY_LIMIT, type Outcome, recordReminder, type Result, waitingOrder } from "./store";

// Long enough for Neon to wake up, or for a short failure to pass.
const DB_STEP: WorkflowStepConfig = { retries: { limit: 4, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" };
// The email service may be over its quota for a while: 5, 10, 20 and 40 minutes.
const EMAIL_STEP: WorkflowStepConfig = { retries: { limit: 4, delay: "5 minutes", backoff: "exponential" }, timeout: "1 minute" };
// About one a week for a year, and more when the order changes. Each look takes a
// few steps, and the free plan allows 1,024 in one run.
const MOST_LOOKS = 150;

// Why nobody is emailed about this one, though there may be managers.
type NotEmailed = "email_off" | "over_limit" | null;
type Due = { do: "remind"; kind: Kind; days: number; counted_from: string; orderId: string; managers: string[]; notEmailed: NotEmailed };
type Look = { do: "stop" } | { do: "wait"; ms: number } | Due;

export class OrderReminders extends WorkflowEntrypoint<Env, unknown> {
  async run(event: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep): Promise<{ looks: number }> {
    const parsed = reminderParamsSchema.safeParse(event.payload);
    if (!parsed.success) throw new NonRetryableError("The run's params are malformed.");
    const params = parsed.data;
    // What this run has already told people, in case writing it down failed.
    const told: { kind: Kind; counted_from: string; days: number }[] = [];

    for (let n = 1; n <= MOST_LOOKS; n++) {
      let look: Look;
      try {
        look = await step.do(`look ${n}`, DB_STEP, () => lookAt(params, told, mailOf(this.env) !== null));
      } catch (error) {
        // The database was away for minutes. An order must not lose its reminders
        // over that, so look again later instead of ending the run.
        console.error({ event: "reminder.look_failed", ...logOf(params), ...errorForLog(error) });
        await step.sleep(`look again later ${n}`, "6 hours");
        continue;
      }
      if (look.do === "stop") return { looks: n };

      if (look.do === "remind") {
        const { kind, days, counted_from, orderId } = look;
        const answers: ("sent" | "failed" | "skipped")[] = [];
        for (const [i, managerId] of look.managers.entries()) {
          try {
            answers.push(await step.do(`email ${n}.${i + 1}`, EMAIL_STEP, () => this.email(params, managerId, { kind, days, counted_from })));
          } catch {
            answers.push("failed"); // every try failed; the next manager still gets theirs
          }
        }
        // The order moved on, or everybody lost the role, while it was sending.
        if (look.managers.length > 0 && answers.every((answer) => answer === "skipped")) {
          told.push({ kind, counted_from, days });
          continue;
        }
        const sent = answers.filter((answer) => answer === "sent").length;
        const failed = answers.filter((answer) => answer === "failed").length;
        const outcome: Outcome = { kind, days, counted_from, sent, failed, result: look.notEmailed ?? resultOf(sent, failed) };
        told.push({ kind, counted_from, days });
        try {
          await step.do(`record ${n}`, DB_STEP, async () => {
            await forTenant(params.tenant, (db) => recordReminder(db, params.tenant.orgId, orderId, outcome), { write: true });
            console.log({ event: "reminder.done", ...logOf(params), kind, days, result: outcome.result, sent, failed });
          });
        } catch (error) {
          console.error({ event: "reminder.not_recorded", ...logOf(params), ...errorForLog(error) });
        }
        continue;
      }

      try {
        await step.waitForEvent(`wait ${n}`, { type: ORDER_CHANGED, timeout: look.ms });
      } catch {
        // Nothing changed before the time was up: the next reminder is due.
      }
    }
    return { looks: MOST_LOOKS };
  }

  // Safe to repeat, except that a crash between sending and saving the step's
  // result sends one email twice. That is better than sending none.
  private async email(params: ReminderParams, managerId: string, about: { kind: Kind; days: number; counted_from: string }): Promise<"sent" | "failed" | "skipped"> {
    const { orgId } = params.tenant;
    const order = await forTenant({ orgId }, (db) => waitingOrder(db, orgId, params.orderNo));
    if (order?.kind !== about.kind || order.counted_from !== about.counted_from) return "skipped";
    const address = await managerEmail(orgId, managerId);
    if (address === null) return "skipped"; // removed or demoted since the look
    const mail = mailOf(this.env);
    if (mail === null) return "failed"; // switched off by a deploy since the look
    return sendReminder(mail, address, { orderNo: params.orderNo, kind: about.kind, days: about.days });
  }
}

async function lookAt({ tenant, orderNo }: ReminderParams, told: { kind: Kind; counted_from: string; days: number }[], emailOn: boolean): Promise<Look> {
  const { orgId } = tenant;
  const order = await forTenant({ orgId }, (db) => waitingOrder(db, orgId, orderNo));
  if (order === null) return { do: "stop" };
  const here = told.filter((t) => t.kind === order.kind && t.counted_from === order.counted_from).map((t) => t.days);
  const next = nextStep({ ...order, told: [...order.told, ...here] });
  if (next.do !== "remind") return next;
  const notEmailed: NotEmailed = !emailOn ? "email_off" : order.today >= DAILY_LIMIT ? "over_limit" : null;
  return { ...next, counted_from: order.counted_from!, orderId: order.id, managers: notEmailed === null ? await managersOf(orgId) : [], notEmailed };
}

function resultOf(sent: number, failed: number): Result {
  if (sent > 0) return failed > 0 ? "partly" : "sent";
  return failed > 0 ? "failed" : "nobody";
}

// IDs only.
const logOf = ({ tenant, orderNo }: ReminderParams) => ({ orgId: tenant.orgId, requestId: tenant.requestId, orderNo });
