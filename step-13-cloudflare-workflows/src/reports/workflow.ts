// The generate_sales_report Workflow: builds one year-end sales report, waits
// for an admin to approve it, and publishes it.
//
//   1. check starter          is the user who started it still a member?
//   2. read orders page N     the next 200 orders of the year, added up in SQL
//   3. add up totals          merge the pages into the report (pure)
//   4. save report            totals into sales_reports, now awaiting approval
//   5. wait for approval      step.waitForEvent, up to 7 days (approve_report)
//   6. cooling-off pause      step.sleep, 1 minute
//   7. publish report         re-check both people's rights, then publish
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
import { forTenant } from "../db/tenant";
import { loadCompanyDatabase, loadMembership } from "../tenant/context";
import {
  APPROVAL_EVENT,
  APPROVAL_TIMEOUT,
  type ApprovalEvent,
  approvalEventSchema,
  COOLING_OFF,
  type ReportOutcome,
  type ReportParams,
  reportParamsSchema,
} from "./params";
import {
  END_REPORT_SQL,
  PAGE_BY_CUSTOMER_SQL,
  PAGE_BY_MONTH_SQL,
  PAGE_BY_PRODUCT_SQL,
  PAGE_END_SQL,
  PUBLISH_SQL,
  REPORT_STATE_SQL,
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
        await endReport(this.env.AUTH_DB, params, "failed", reason, ["running", "awaiting_approval"]);
        console.error("report.failed", { ...logOf(params), error: errorName(error) });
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
      console.log("report.started", logOf(params));
      return { ok: true, tenant: { orgId, database: starter.database } };
    });
    if (!start.ok) return start.outcome;
    const { tenant } = start;

    // 2. The year's orders, a page at a time. Each page is its own step, so
    // a failure on page 7 doesn't read pages 1 to 6 again.
    // Safe to repeat: the same cursor always gives the same page, and the
    // progress note it writes is the same each time (and only while running).
    const pages: PageTotals[] = [];
    let after: PageTotals["next"] = null;
    for (let n = 1; ; n++) {
      if (n > MAX_PAGES) {
        const reason = `the year has more than ${MAX_PAGES * PAGE_SIZE} orders, more than one report can cover`;
        const ended = await step.do("refuse: too many orders", DB_STEP, () => refuse(this.env.AUTH_DB, params, reason, ["running"]));
        return ended.outcome;
      }
      const cursor: PageTotals["next"] = after;
      const page: PageTotals = await step.do(`read orders page ${n}`, DB_STEP, async (): Promise<PageTotals> => {
        await forTenant(tenant, (db) => db.query(SET_STEP_SQL, [orgId, params.reportId, `reading orders (page ${n})`]), {
          write: true,
        });
        return readPage(tenant, params.year, cursor);
      });
      pages.push(page);
      if (page.next === null) break;
      after = page.next;
    }

    // 3. Merge the pages. Pure: the same pages always give the same report.
    const report = await step.do("add up totals", async () => mergePages(params.year, pages));

    // 4. Save the report, if the starter is still a member right now (a
    // consequential write). Safe to repeat: the UPDATE only moves a report
    // from 'running', so a second run finds it moved and changes nothing.
    const saved = await step.do("save report", DB_STEP, async (): Promise<{ ok: true } | Ended> => {
      const starter = await loadMembership(this.env.AUTH_DB, orgId, userId);
      if (starter === null) return refuse(this.env.AUTH_DB, params, "the user who started it is no longer a member of the company", ["running"]);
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
      console.log("report.saved", { ...logOf(params), orders: report.orders });
      return { ok: true };
    });
    if (!saved.ok) return saved.outcome;

    // 5. Wait for an admin's approval (approve_report sends the event). The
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
        console.warn("report.expired", logOf(params));
        return { expired: true };
      });
      return { outcome: "expired" };
    }

    // 6. A cooling-off pause before publishing: a mistaken approval, or the
    // approver's demotion, can still stop the report. Durable like a step: a
    // run that resumes after it doesn't sleep again.
    await step.sleep("cooling-off pause", COOLING_OFF);

    // 7. Publish, if both people still have the right to it NOW, read from D1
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
              : null;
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
      console.log("report.published", { ...logOf(params), approvalRequestId: approval.requestId });
      return { outcome: "published" };
    });
    return published;
  }
}

// ---- inside steps -----------------------------------------------------------

// One page: where it ends, then its totals by month, product and customer,
// all in one read-only transaction so they describe the same orders.
async function readPage(tenant: Tenant, year: number, after: PageTotals["next"]): Promise<PageTotals> {
  return forTenant(tenant, async (db) => {
    const range = [tenant.orgId, year, after?.date ?? null, after?.no ?? null];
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

type EndStatus = "refused" | "expired" | "failed";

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

async function refuse(authDb: D1Database, params: ReportParams, reason: string, from: string[]): Promise<Ended> {
  await endReport(authDb, params, "refused", `Stopped: ${reason}.`, from);
  console.warn("report.refused", { ...logOf(params), reason });
  return { ok: false, outcome: { outcome: "refused", reason } };
}

async function currentStatus(db: Parameters<Parameters<typeof forTenant>[1]>[0], orgId: string, reportId: string): Promise<string> {
  const { rows } = await db.query<{ status: string }>(REPORT_STATE_SQL, [orgId, reportId]);
  return rows[0]?.status ?? "missing";
}

// What the logs may say about a run: IDs, never sales figures or names.
function logOf(params: ReportParams) {
  return { reportId: params.reportId, year: params.year, requestId: params.tenant.requestId };
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

// Postgres CHECKs reasons at 300 characters.
function shorten(text: string): string {
  return text.length <= 300 ? text : `${text.slice(0, 296).replace(/\s+\S*$/, "")} ...`;
}
