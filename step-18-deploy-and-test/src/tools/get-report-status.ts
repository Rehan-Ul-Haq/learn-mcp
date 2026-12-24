import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { describePeriod, periodFromDates } from "../reports/period";
import { runStatus } from "../reports/run";
import { VISIBLE_REPORT_SQL } from "../reports/store";
import type { SalesReport } from "../reports/totals";
import { databaseErrorResult } from "../sales/format";
import type { TenantContext } from "../tenant/context";
import { needs } from "../auth/scopes";
import { markUntrusted, oneLine, quoted } from "../security/untrusted";

// Step 13: where a sales report has got, and a short summary once it is built.
//
// Who sees what: a member sees the reports they started; an admin sees every
// report in their company, because admins approve them. The company always
// comes from the token (row-level security and org_id = $1), so another
// company's report, a colleague's (for a member) and an ID nobody used all
// get the same "no report" answer.
//
// The sales_reports row in Neon is the source of truth, and it is read FIRST.
// Only for a report the caller may see, and only while it is still being
// built or approved, does the tool ask the Workflow engine for live news (is
// it retrying a step? did it fail?). A run ID alone never opens anything.

const STATUSES = [
  "running",
  "awaiting_confirmation",
  "awaiting_approval",
  "published",
  "refused",
  "expired",
  "failed",
  "cancelled",
] as const;
type Status = (typeof STATUSES)[number];
// How many products and customers the summary shows; the full report has more.
const SUMMARY_ROWS = 3;

const lineOutput = z.object({ name: z.string(), orders: z.number().int(), units: z.number().int(), revenue: z.number() });
const statusOutput = z.object({
  report_id: z.uuid(),
  // The year, when the report covers exactly January to December of it; null
  // for any other period. from_month and to_month are always there.
  year: z.number().int().nullable(),
  from_month: z.string(),
  to_month: z.string(),
  status: z.enum(STATUSES),
  status_reason: z.string().nullable(),
  current_step: z.string().nullable(),
  // What the Workflow engine says about the run, while it is in progress.
  run_status: z.string().nullable(),
  run_error: z.string().nullable(),
  started_by_me: z.boolean(),
  approved_by_me: z.boolean(),
  started_at: z.string(),
  published_at: z.string().nullable(),
  summary: z
    .object({
      orders: z.number().int(),
      units: z.number().int(),
      revenue: z.number(),
      best_month: lineOutput.nullable(),
      top_products: z.array(lineOutput),
      top_customers: z.array(lineOutput),
    })
    .nullable(),
});

// Step 18: "you haven't started any" is a normal answer, not a failure (see
// get-import-status.ts). When `started` is false, no other field is there.
const maybeStatus = statusOutput.partial().extend({ started: z.boolean() });

export function registerGetReportStatus(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "get_report_status",
    {
      // Step 16: the token must carry sales:read (src/auth/scopes.ts).
      scopeChallenge: needs.read,
      title: "Check a sales report",
      description:
        "Report where one of the user's sales reports (from generate_sales_report) has got: its " +
        "status (running, awaiting_confirmation, awaiting_approval, published, refused, expired, failed or cancelled), " +
        `the step it is on, any error, and once it is built a short summary: the period's totals, the best month and the top ${SUMMARY_ROWS} products and customers ` +
        "by revenue. Leave report_id out for the user's latest report. Members see the reports they started; " +
        "company admins see every report in the company. While a report is running, wait a little before checking " +
        "again rather than calling in a loop.",
      inputSchema: z.strictObject({
        report_id: z.uuid().optional().describe("The report ID generate_sales_report returned. Omit for the latest report."),
      }),
      outputSchema: maybeStatus,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ report_id }) => {
      let row: ReportRow | undefined;
      try {
        row = await forTenant(ctx, async (db) =>
          (await db.query<ReportRow>(VISIBLE_REPORT_SQL, [ctx.orgId, report_id ?? null, ctx.userId, ctx.role === "admin"])).rows[0],
        );
      } catch (error) {
        return databaseErrorResult(error);
      }
      if (!row) {
        if (!report_id) {
          const text = "You haven't started any sales reports yet. Use generate_sales_report to start one.";
          return { content: [{ type: "text", text }], structuredContent: { started: false } };
        }
        const text = `You have no report with ID ${report_id}. Check the ID generate_sales_report gave you.`;
        return { isError: true, content: [{ type: "text", text }] };
      }

      // Live news from the engine, only for a report still in progress.
      const run = row.status === "running" || row.status === "awaiting_confirmation" || row.status === "awaiting_approval" ? await runStatus(row.report_id) : null;
      const report = row.totals;
      const summary = report
        ? {
            orders: report.orders,
            units: report.units,
            revenue: report.revenue,
            best_month: report.orders > 0 ? [...report.months].sort((a, b) => b.revenue - a.revenue)[0] : null,
            top_products: report.products.slice(0, SUMMARY_ROWS),
            top_customers: report.customers.slice(0, SUMMARY_ROWS),
          }
        : null;
      const result = {
        report_id: row.report_id,
        year: row.year,
        ...monthsOf(row),
        status: row.status,
        status_reason: row.status_reason,
        current_step: row.current_step,
        run_status: run?.status ?? null,
        run_error: run?.error ?? null,
        started_by_me: row.started_by_me,
        approved_by_me: row.approved_by_me ?? false,
        started_at: row.started_at,
        published_at: row.published_at,
        summary,
      };
      return markUntrusted({ content: [{ type: "text", text: describe(result) }], structuredContent: { started: true, ...result } }, outsiderFields(result));
    },
  );
}

type ReportRow = {
  report_id: string;
  year: number | null;
  period_from: string;
  period_to: string;
  status: Status;
  status_reason: string | null;
  current_step: string | null;
  started_by_me: boolean;
  approved_by_me: boolean | null;
  order_count: number | null;
  revenue: number | null;
  totals: SalesReport | null;
  started_at: string;
  published_at: string | null;
};

function monthsOf(row: ReportRow): { from_month: string; to_month: string } {
  const period = periodFromDates(row.period_from, row.period_to);
  return { from_month: period.from, to_month: period.to };
}

// Step 16: what in this answer other people wrote, for the "data, not
// instructions" notice (src/security/untrusted.ts): the top products' and
// customers' names, and an error message passed on from the Workflow engine.
function outsiderFields(r: z.infer<typeof statusOutput>): string[] {
  const fields: string[] = [];
  if (r.summary?.top_products.length) fields.push("product names");
  if (r.summary?.top_customers.length) fields.push("customer names");
  if (r.run_error) fields.push("Workflow error messages");
  return fields;
}

function describe(r: z.infer<typeof statusOutput>): string {
  const lines: string[] = [];
  const head = `Sales report ${r.report_id} for ${describePeriod({ from: r.from_month, to: r.to_month })}`;
  switch (r.status) {
    case "awaiting_confirmation":
      lines.push(
        `${head} covers more than a year, so it is waiting for the user who started it to confirm its size, ` +
          "in the app where they started it (through the task). It is cancelled if nobody confirms it within 24 hours.",
      );
      break;
    case "running":
      lines.push(`${head} is being built${r.current_step ? `: ${r.current_step}` : ""}.`);
      // An engine error can quote anything a step threw: one quoted line.
      if (r.run_status === "errored") lines.push(`The run failed${r.run_error ? ` (${quoted(r.run_error)})` : ""}. Start the report again.`);
      else if (r.run_error) lines.push(`A step failed and is being retried: ${quoted(r.run_error)}`);
      else lines.push("Check again in a minute.");
      break;
    case "awaiting_approval":
      lines.push(`${head} is built and ${r.current_step ?? "waiting for an admin to approve it"}.`);
      if (r.current_step?.startsWith("approved")) lines.push("Check again in a minute to see it published.");
      else lines.push("A company admin can approve it with approve_report. It expires if nobody approves it within 7 days.");
      break;
    case "published":
      lines.push(`${head} was published at ${r.published_at}${r.approved_by_me ? ", approved by you" : ""}.`);
      break;
    default:
      lines.push(`${head} ended as ${r.status}. ${oneLine(r.status_reason ?? "", 500)}`.trim());
  }
  if (r.summary) {
    const s = r.summary;
    lines.push(`Totals: ${s.orders} orders, ${s.units} units, revenue ${money(s.revenue)}.`);
    if (s.best_month) lines.push(`Best month: ${s.best_month.name} (${money(s.best_month.revenue)}).`);
    if (s.top_products.length > 0) lines.push(`Top products: ${s.top_products.map((p) => `${quoted(p.name)} (${money(p.revenue)})`).join(", ")}.`);
    if (s.top_customers.length > 0) lines.push(`Top customers: ${s.top_customers.map((c) => `${quoted(c.name)} (${money(c.revenue)})`).join(", ")}.`);
  }
  return lines.join("\n");
}

function money(value: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
