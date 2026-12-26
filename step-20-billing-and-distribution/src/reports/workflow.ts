// The generate_sales_report Workflow: builds one sales report for a period of
// up to 24 months, waits for an admin to approve it, and publishes it.
//
//   1. check starter          is the user who started it still a member?
//   2. measure period         count the period's orders (for progress), and
//                             ask the starter to confirm a report longer
//                             than 12 months (step 14)
//   2a. wait for size confirmation   step.waitForEvent, up to 24 hours
//                             (tasks/update), only for an unconfirmed long report
//   2b. check confirmation    re-check the starter's membership, then go on
//                             or cancel
//   3. read orders page N     the next 200 orders of the period, added up in SQL
//   4. add up totals          merge the pages into the report (pure)
//   5. save report            totals into sales_reports, now awaiting approval
//                             (the MCP task is complete from here)
//   6. wait for approval      step.waitForEvent, up to 7 days (approve_report)
//   7. cooling-off pause      step.sleep, 1 minute
//   8. publish report         re-check both people's rights, then publish
//
// Step 14 made this run the engine behind an MCP task (src/tasks/): the task
// ID is this run's instance ID, and its status is read from the row this run
// keeps up to date (current_step is the task's progress message).
//
// Durable execution: Cloudflare saves what each finished step returns. If the
// Worker crashes, is redeployed or goes idle (as it does while it waits), the
// run starts run() again from the top, and every finished step hands back its
// saved result instead of running again. So:
//   - Everything that reads, writes or logs happens INSIDE a step. Code
//     between steps may run several times, so it only decides what to do
//     next, from the params and the steps' saved results.
//   - Every step is safe to run twice (idempotent): a step that failed after
//     its write, but before Cloudflare saved its result, is simply run again.
//     Each step's comment says why a second run changes nothing.
//   - Step names never change between runs (a page's number is part of its
//     name, worked out from earlier steps' results, never from a clock).
//
// Authority at run time (AGENTS.md): the run can last days, so nothing about
// rights is trusted from when it started. The steps that act (save, publish)
// read the users' membership and role from D1 right before they act.

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { DatabaseError } from "../db/client";
import { planDropped } from "../billing/gate";
import { forTenant } from "../db/tenant";
import { loadCompanyDatabase, loadMembership } from "../tenant/context";
import {
  APPROVAL_EVENT,
  APPROVAL_TIMEOUT,
  type ApprovalEvent,
  approvalEventSchema,
  CONFIRM_EVENT,
  CONFIRM_TIMEOUT,
  type ConfirmEvent,
  confirmEventSchema,
  COOLING_OFF,
  type ReportOutcome,
  type ReportParams,
  reportParamsSchema,
} from "./params";
import { describePeriod, isLarge, monthsIn, periodDates } from "./period";
import {
  ASK_CONFIRMATION_SQL,
  COUNT_PERIOD_SQL,
  END_REPORT_SQL,
  PAGE_BY_CUSTOMER_SQL,
  PAGE_BY_MONTH_SQL,
  PAGE_BY_PRODUCT_SQL,
  PAGE_END_SQL,
  PUBLISH_SQL,
  REPORT_STATE_SQL,
  RESUME_AFTER_CONFIRMATION_SQL,
  SAVE_REPORT_SQL,
  SET_STEP_SQL,
} from "./store";
import { mergePages, type PageTotals, type PartialRow } from "./totals";

// Orders per page. Small enough that a page's SQL answers quickly and its
// result stays a few KB (a step result may be at most 1 MiB).
export const PAGE_SIZE = 200;
// At most this many pages (20,000 orders) in one report, far inside the
// Workers Free plan's 1,024 steps per run.
export const MAX_PAGES = 100;

// Retries for every step that talks to Neon or D1: 4 more tries, waiting
// 10, 20, 40 then 80 seconds, long enough for a sleeping Neon compute to
// wake or a network blip to pass. Each try may take up to 2 minutes.
const DB_STEP: WorkflowStepConfig = {
  retries: { limit: 4, delay: "10 seconds", backoff: "exponential" },
  timeout: "2 minutes",
};

// Where the company's data lives, worked out from D1 inside a step.
type Tenant = { orgId: string; database: string };
type Ended = { ok: false; outcome: ReportOutcome };

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, unknown> {
  async run(event: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep): Promise<ReportOutcome> {
    // The params are checked, not trusted: a Workflow's type parameter checks
    // nothing at run time. A malformed run can't be fixed by retrying.
    const parsed = reportParamsSchema.safeParse(event.payload);
    if (!parsed.success || parsed.data.reportId !== event.instanceId) {
      throw new NonRetryableError("The report's params are malformed.");
    }
    const params = parsed.data;

    try {
      return await this.buildAndPublish(params, step);
    } catch (error) {
      // A step ran out of retries (for example, Neon was down for minutes).
      // Record it, so the report doesn't say "running" forever, then let the
      // run end as errored.
      await step.do("record failure", DB_STEP, async () => {
        const reason =
          error instanceof DatabaseError
            ? `The report couldn't be built: ${error.message} Start it again.`
            : "The report couldn't be built because of an error on the server. Start it again.";
        await endReport(this.env.AUTH_DB, params, "failed", reason, ["running", "awaiting_confirmation", "awaiting_approval"]);
        console.error({ event: "report.failed", ...logOf(params), error: errorName(error) });
        return { recorded: true };
      });
      throw error;
    }
  }

  private async buildAndPublish(params: ReportParams, step: WorkflowStep): Promise<ReportOutcome> {
    const { orgId, userId } = params.tenant;

    // 1. Is the user who started it still a member? Their company's database
    // comes from D1 too, never from the params.
    // Safe to repeat: it only reads, and its one write (ending the report as
    // refused) is guarded by status = 'running'.
    const start = await step.do("check starter", DB_STEP, async (): Promise<{ ok: true; tenant: Tenant } | Ended> => {
      const starter = await loadMembership(this.env.AUTH_DB, orgId, userId);
      if (starter === null) return refuse(this.env.AUTH_DB, params, "the user who started it is no longer a member of the company", ["running"]);
      // Step 20: and the company must still be on the plan it was started on.
      const dropped = await planDropped(orgId, params.planRank);
      if (dropped) return refuse(this.env.AUTH_DB, params, dropped, ["running"]);
      console.log({ event: "report.started", ...logOf(params) });
      return { ok: true, tenant: { orgId, database: starter.database } };
    });
    if (!start.ok) return start.outcome;
    const { tenant } = start;
    const dates = periodDates(params.period);

    // 2. How big is the period? Its order count gives the progress message
    // ("page 3 of 7"), and the size a long report's starter is asked about.
    // A report longer than 12 months that nobody has confirmed stops here to
    // ask (the task's input_required status).
    // Safe to repeat: the count only reads, and the move to
    // 'awaiting_confirmation' is guarded by status = 'running'.
    const askFirst = isLarge(params.period) && !params.confirmed;
    // Step 16 (authority at run time): the starter may have left since step
    // 1, so this read, like every read below, first checks they still belong.
    const measured = await step.do("measure period", DB_STEP, async (): Promise<{ ok: true; orders: number } | Ended> => {
      const gone = await starterGone(this.env.AUTH_DB, params);
      if (gone) return gone;
      return forTenant(
        tenant,
        async (db) => {
          const orders = (await db.query<{ orders: number }>(COUNT_PERIOD_SQL, [orgId, dates.from, dates.to])).rows[0]?.orders ?? 0;
          if (askFirst) await db.query(ASK_CONFIRMATION_SQL, [orgId, params.reportId, orders]);
          return { ok: true as const, orders };
        },
        { write: askFirst },
      );
    });
    if (!measured.ok) return measured.outcome;
    const totalPages = Math.max(1, Math.ceil(measured.orders / PAGE_SIZE));

    // 2a. Wait for the starter's answer (tasks/update sends it). The instance
    // sleeps meanwhile, using no CPU. No answer within CONFIRM_TIMEOUT: the
    // report is cancelled.
    if (askFirst) {
      console.log({ event: "report.awaiting_confirmation", ...logOf(params), orders: measured.orders });
      let answer: ConfirmEvent;
      try {
        const event = await step.waitForEvent<ConfirmEvent>("wait for size confirmation", { type: CONFIRM_EVENT, timeout: CONFIRM_TIMEOUT });
        answer = confirmEventSchema.parse(event.payload);
      } catch {
        // Safe to repeat: ends the report only if it is still waiting.
        const ended = await step.do("cancel: not confirmed", DB_STEP, () =>
          cancel(this.env.AUTH_DB, params, `nobody confirmed its size within ${CONFIRM_TIMEOUT}`),
        );
        return ended.outcome;
      }

      // 2b. Authority at run time: the answer may arrive hours after the
      // question. Right now, is the person who answered the starter, and is
      // the starter still a member of the company? Otherwise the report is
      // cancelled with the reason, and nothing more is read.
      // Safe to repeat: both writes are guarded by 'awaiting_confirmation'.
      const confirmed = await step.do("check confirmation", DB_STEP, async (): Promise<{ ok: true } | Ended> => {
        const starter = await loadMembership(this.env.AUTH_DB, orgId, userId);
        const refusal =
          starter === null
            ? "the user who started it is no longer a member of the company"
            : answer.userId !== userId
              ? "the answer came from someone other than the user who started it"
              : !answer.accepted
                ? "you chose not to build a report this size"
                : await planDropped(orgId, params.planRank); // step 20
        if (refusal) return cancel(this.env.AUTH_DB, params, refusal);
        const status = await forTenant(
          tenant,
          async (db) => {
            await db.query(RESUME_AFTER_CONFIRMATION_SQL, [orgId, params.reportId]);
            return currentStatus(db, orgId, params.reportId);
          },
          { write: true },
        );
        // 'running' whether this run resumed it or an earlier try did; anything
        // else means it was cancelled meanwhile (tasks/cancel).
        if (status !== "running") return { ok: false, outcome: { outcome: "stopped", status } };
        console.log({ event: "report.confirmed", ...logOf(params), confirmRequestId: answer.requestId });
        return { ok: true };
      });
      if (!confirmed.ok) return confirmed.outcome;
    }

    // 3. The period's orders, a page at a time. Each page is its own step, so
    // a failure on page 7 doesn't read pages 1 to 6 again.
    // Safe to repeat: the same cursor always gives the same page, and the
    // progress note it writes is the same each time (and only while running).
    // "of N" comes from the count above; orders added since can make a page
    // more, so N never shows less than the page being read.
    const pages: PageTotals[] = [];
    let after: PageTotals["next"] = null;
    for (let n = 1; ; n++) {
      if (n > MAX_PAGES) {
        const reason = `the period has more than ${MAX_PAGES * PAGE_SIZE} orders, more than one report can cover`;
        const ended = await step.do("refuse: too many orders", DB_STEP, () => refuse(this.env.AUTH_DB, params, reason, ["running"]));
        return ended.outcome;
      }
      const cursor: PageTotals["next"] = after;
      const read = await step.do(`read orders page ${n}`, DB_STEP, async (): Promise<{ ok: true; page: PageTotals } | Ended> => {
        // Step 16: no page is read for someone who has left the company.
        const gone = await starterGone(this.env.AUTH_DB, params);
        if (gone) return gone;
        const progress = `reading orders: page ${n} of ${Math.max(n, totalPages)}`;
        await forTenant(tenant, (db) => db.query(SET_STEP_SQL, [orgId, params.reportId, progress]), { write: true });
        return { ok: true, page: await readPage(tenant, dates, cursor) };
      });
      if (!read.ok) return read.outcome;
      const { page } = read;
      pages.push(page);
      if (page.next === null) break;
      after = page.next;
    }

    // 4. Merge the pages. Pure: the same pages always give the same report.
    const report = await step.do("add up totals", async () => mergePages(params.period, pages));

    // 5. Save the report, if the starter is still a member right now (a
    // consequential write). Safe to repeat: the UPDATE only moves a report
    // from 'running', so a second run finds it moved and changes nothing.
    const saved = await step.do("save report", DB_STEP, async (): Promise<{ ok: true } | Ended> => {
      const starter = await loadMembership(this.env.AUTH_DB, orgId, userId);
      if (starter === null) return refuse(this.env.AUTH_DB, params, "the user who started it is no longer a member of the company", ["running"]);
      const dropped = await planDropped(orgId, params.planRank); // step 20
      if (dropped) return refuse(this.env.AUTH_DB, params, dropped, ["running"]);
      const status = await forTenant(
        { orgId, database: starter.database },
        async (db) => {
          await db.query(SAVE_REPORT_SQL, [orgId, params.reportId, JSON.stringify(report), report.orders, report.revenue]);
          return currentStatus(db, orgId, params.reportId);
        },
        { write: true },
      );
      // 'awaiting_approval' whether this run saved it or an earlier one did.
      if (status !== "awaiting_approval") return { ok: false, outcome: { outcome: "stopped", status } };
      console.log({ event: "report.saved", ...logOf(params), orders: report.orders });
      return { ok: true };
    });
    if (!saved.ok) return saved.outcome;

    // 6. Wait for an admin's approval (approve_report sends the event). The
    // instance sleeps meanwhile: no CPU, and on the Free plan it doesn't
    // count toward the 100 instances that may run at once. If nobody
    // approves within APPROVAL_TIMEOUT, waitForEvent throws.
    let approval: ApprovalEvent;
    try {
      const event = await step.waitForEvent<ApprovalEvent>("wait for approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      approval = approvalEventSchema.parse(event.payload);
    } catch {
      // Safe to repeat: ends the report only if it is still waiting.
      await step.do("mark expired", DB_STEP, async () => {
        const reason = `Nobody approved it within ${APPROVAL_TIMEOUT}. Start a new report if it is still needed.`;
        await endReport(this.env.AUTH_DB, params, "expired", reason, ["awaiting_approval"]);
        console.warn({ event: "report.expired", ...logOf(params) });
        return { expired: true };
      });
      return { outcome: "expired" };
    }

    // 7. A cooling-off pause before publishing: a mistaken approval, or the
    // approver's demotion, can still stop the report. Durable like a step: a
    // run that resumes after it doesn't sleep again.
    await step.sleep("cooling-off pause", COOLING_OFF);

    // 8. Publish, if both people still have the right to it NOW, read from D1
    // right before the write: the approver must still be an admin of the
    // company, and the starter still a member. Otherwise end it as refused.
    // Safe to repeat: both endings are guarded by status = 'awaiting_approval'.
    const published = await step.do("publish report", DB_STEP, async (): Promise<ReportOutcome> => {
      const approver = await loadMembership(this.env.AUTH_DB, orgId, approval.approverId);
      const starter = await loadMembership(this.env.AUTH_DB, orgId, userId);
      const refusal =
        approver === null
          ? "the admin who approved it is no longer a member of the company"
          : approver.role !== "admin"
            ? "the person who approved it is no longer a company admin"
            : starter === null
              ? "the user who started it is no longer a member of the company"
              : await planDropped(orgId, params.planRank); // step 20
      if (refusal) return (await refuse(this.env.AUTH_DB, params, refusal, ["awaiting_approval"])).outcome;

      const database = (starter ?? approver)!.database;
      const status = await forTenant(
        { orgId, database },
        async (db) => {
          await db.query(PUBLISH_SQL, [orgId, params.reportId, approval.approverId]);
          return currentStatus(db, orgId, params.reportId);
        },
        { write: true },
      );
      if (status !== "published") return { outcome: "stopped", status };
      console.log({ event: "report.published", ...logOf(params), approvalRequestId: approval.requestId });
      return { outcome: "published" };
    });
    return published;
  }
}

// ---- inside steps -----------------------------------------------------------

// One page: where it ends, then its totals by month, product and customer,
// all in one read-only transaction so they describe the same orders.
async function readPage(tenant: Tenant, dates: { from: string; to: string }, after: PageTotals["next"]): Promise<PageTotals> {
  return forTenant(tenant, async (db) => {
    const range = [tenant.orgId, dates.from, dates.to, after?.date ?? null, after?.no ?? null];
    const end = await db.query<{ last_date: string; last_no: string; orders: number }>(PAGE_END_SQL, [...range, PAGE_SIZE]);
    const last = end.rows[0];
    if (!last) return { orders: 0, next: null, months: [], products: [], customers: [] };

    type Row = { key: string; name?: string; orders: number; units: number; cents: string };
    const totals = async (sql: string) =>
      (await db.query<Row>(sql, [...range, last.last_date, last.last_no])).rows.map(
        (r): PartialRow => ({ key: r.key, name: r.name ?? r.key, orders: r.orders, units: r.units, cents: Number(r.cents) }),
      );
    return {
      orders: last.orders,
      // A full page may have more orders after it; a short one is the last.
      next: last.orders === PAGE_SIZE ? { date: last.last_date, no: last.last_no } : null,
      months: await totals(PAGE_BY_MONTH_SQL),
      products: await totals(PAGE_BY_PRODUCT_SQL),
      customers: await totals(PAGE_BY_CUSTOMER_SQL),
    };
  });
}

type EndStatus = "refused" | "expired" | "failed" | "cancelled";

// Ends the report without publishing it, with the reason, but only from the
// statuses given: an ending never overwrites a published report.
async function endReport(authDb: D1Database, params: ReportParams, status: EndStatus, reason: string, from: string[]): Promise<void> {
  const { orgId } = params.tenant;
  // Acts for no user (they may have left), so the company's database comes
  // from the tenants table, not from anyone's membership.
  const database = await loadCompanyDatabase(authDb, orgId);
  await forTenant({ orgId, database }, (db) => db.query(END_REPORT_SQL, [orgId, params.reportId, status, shorten(reason), from]), {
    write: true,
  });
}

// Step 14: cancels a report that was waiting for its size to be confirmed.
// The reason is written for the user who started it ("Cancelled: you chose
// not to build a report this size.").
async function cancel(authDb: D1Database, params: ReportParams, reason: string): Promise<Ended> {
  await endReport(authDb, params, "cancelled", `Cancelled: ${reason}.`, ["awaiting_confirmation"]);
  console.warn({ event: "report.cancelled", ...logOf(params), reason });
  return { ok: false, outcome: { outcome: "cancelled", reason } };
}

// Step 16: the starter's membership, read from D1 right now. If they have
// left (or, step 20, the company's plan has dropped), the report is refused with the reason (only while it is still
// running or waiting, so a repeat of this step changes nothing) and the
// caller stops before reading anything more.
async function starterGone(authDb: D1Database, params: ReportParams): Promise<Ended | null> {
  const starter = await loadMembership(authDb, params.tenant.orgId, params.tenant.userId);
  // Step 20: the company's plan is checked in the same place, for the same reason.
  const reason =
    starter === null ? "the user who started it is no longer a member of the company" : await planDropped(params.tenant.orgId, params.planRank);
  if (reason === null) return null;
  return refuse(authDb, params, reason, ["running", "awaiting_confirmation"]);
}

async function refuse(authDb: D1Database, params: ReportParams, reason: string, from: string[]): Promise<Ended> {
  await endReport(authDb, params, "refused", `Stopped: ${reason}.`, from);
  console.warn({ event: "report.refused", ...logOf(params), reason });
  return { ok: false, outcome: { outcome: "refused", reason } };
}

async function currentStatus(db: Parameters<Parameters<typeof forTenant>[1]>[0], orgId: string, reportId: string): Promise<string> {
  const { rows } = await db.query<{ status: string }>(REPORT_STATE_SQL, [orgId, reportId]);
  return rows[0]?.status ?? "missing";
}

// What the logs may say about a run: IDs, never sales figures or names.
function logOf(params: ReportParams) {
  return { reportId: params.reportId, period: describePeriod(params.period), months: monthsIn(params.period), requestId: params.tenant.requestId };
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

// Postgres CHECKs reasons at 300 characters.
function shorten(text: string): string {
  return text.length <= 300 ? text : `${text.slice(0, 296).replace(/\s+\S*$/, "")} ...`;
}
