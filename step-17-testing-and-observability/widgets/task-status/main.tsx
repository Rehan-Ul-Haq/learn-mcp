import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  type ReportLine,
  type ReportStatusView,
  reportConfirmOutput,
  reportDoneOutput,
  reportStartedOutput,
  reportStatusView,
  type SavedReport,
} from "../../src/widgets/contracts";
import { formatCount, formatMonth, formatRs } from "../shared/format";
import { Empty, ErrorBox, Loading, Waiting } from "../shared/StateViews";
import { resultText } from "../shared/result";
import { callTool, useWidget } from "../shared/useWidget";
import "../shared/styles.css";

// TaskStatus (step 14): a sales report's progress, then the finished report.
// Shown with generate_sales_report.
//
// MCP Apps lets a page call the server's TOOLS, not tasks/get, so the page
// follows a running report with get_report_status (app.callServerTool, through
// the host, as the signed-in user). That works the same in a host that runs
// the report as an MCP task and in one that doesn't. When the host hands the
// page the task's own result (the saved report), it shows that at once.
//
// The steps it shows come from the Workflow's own steps (src/reports/workflow.ts):
// counting the period's orders, (confirming a long report,) reading the
// orders page by page, then saved and waiting for an admin's approval.

// How often to ask while the report is being built, and for how long.
const POLL_MS = 3_000;
const GIVE_UP_MS = 10 * 60_000;
const STILL_BUILDING = ["running", "awaiting_confirmation"];

type Summary = {
  orders: number;
  units: number;
  revenue: number;
  best: ReportLine | null;
  products: ReportLine[];
  customers: ReportLine[];
  months: ReportLine[] | null; // only in the full report
};

function fromReport(report: SavedReport): Summary {
  const best = report.orders > 0 ? [...report.months].sort((a, b) => b.revenue - a.revenue)[0] : null;
  return {
    orders: report.orders,
    units: report.units,
    revenue: report.revenue,
    best,
    products: report.products.slice(0, 5),
    customers: report.customers.slice(0, 5),
    months: report.months,
  };
}

function fromStatus(status: ReportStatusView): Summary | null {
  const s = status.summary;
  if (!s) return null;
  return { orders: s.orders, units: s.units, revenue: s.revenue, best: s.best_month, products: s.top_products, customers: s.top_customers, months: null };
}

function TaskStatus() {
  const widget = useWidget("Stockroom sales report");
  const { app, result } = widget;
  const [reportId, setReportId] = useState<string | null>(null);
  const [status, setStatus] = useState<ReportStatusView | null>(null);
  const [finished, setFinished] = useState<Summary | null>(null);
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  const [confirm, setConfirm] = useState<{ months: number; orders: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const startedAt = useRef(Date.now());

  // The tool's result: the finished report, a request to confirm, or a report
  // that has started (follow it).
  useEffect(() => {
    if (!result) return;
    if (result.isError) return setError(resultText(result) || "The report couldn't be started.");
    const done = reportDoneOutput.safeParse(result.structuredContent);
    if (done.success) {
      setFinished(fromReport(done.data.report));
      setPeriod(done.data.report.period);
      setReportId(done.data.report_id);
      return;
    }
    const ask = reportConfirmOutput.safeParse(result.structuredContent);
    if (ask.success) return setConfirm(ask.data);
    const started = reportStartedOutput.safeParse(result.structuredContent);
    if (started.success) {
      setReportId(started.data.report_id);
      setPeriod({ from: started.data.from_month, to: started.data.to_month });
      startedAt.current = Date.now();
      return;
    }
    setError("This result isn't in the shape this screen expects. The answer in the chat has the details.");
  }, [result]);

  // Follow a running report until it is built (or ends), then stop.
  useEffect(() => {
    if (!app || !reportId || finished) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      const answer = await callTool(app, "get_report_status", { report_id: reportId });
      if (stopped) return;
      if (answer.isError) return setError(resultText(answer));
      const parsed = reportStatusView.safeParse(answer.structuredContent);
      if (!parsed.success) return setError("The report's status isn't in the shape this screen expects.");
      setStatus(parsed.data);
      if (!STILL_BUILDING.includes(parsed.data.status)) {
        const summary = fromStatus(parsed.data);
        if (summary) setFinished(summary);
        return;
      }
      if (Date.now() - startedAt.current > GIVE_UP_MS) return; // the chat can still check on it
      timer = setTimeout(check, POLL_MS);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [app, reportId, finished]);

  if (error) return <main className="widget"><ErrorBox title="Sales report">{error}</ErrorBox></main>;
  if (confirm) {
    return (
      <main className="widget">
        <h1>Sales report</h1>
        <p className="notice">
          This report would cover {confirm.months} months ({formatCount(confirm.orders)} orders), more than a year. Nothing has
          started: confirm in the chat to build it.
        </p>
      </main>
    );
  }
  if (!result) return <main className="widget"><Waiting widget={widget} /></main>;

  const title = period ? `Sales report: ${formatMonth(period.from)} to ${formatMonth(period.to)}` : "Sales report";
  return (
    <main className="widget" aria-busy={!finished && !ended(status)}>
      <h1>{title}</h1>
      {finished ? (
        <Finished summary={finished} status={status} />
      ) : status ? (
        <Progress status={status} />
      ) : (
        <Loading>Starting the report…</Loading>
      )}
    </main>
  );
}

function ended(status: ReportStatusView | null): boolean {
  return status !== null && !STILL_BUILDING.includes(status.status);
}

// "reading orders: page 3 of 7" → 3 and 7, for the progress bar.
function pages(step: string | null): { n: number; of: number } | null {
  const match = /page (\d+) of (\d+)/.exec(step ?? "");
  return match ? { n: Number(match[1]), of: Number(match[2]) } : null;
}

function Progress({ status }: { status: ReportStatusView }) {
  if (ended(status)) {
    // Ended without a report: refused, cancelled or failed, with the reason.
    return <ErrorBox title={`The report ${status.status === "cancelled" ? "was cancelled" : "was not built"}`}>{status.status_reason ?? status.run_error ?? ""}</ErrorBox>;
  }
  const waiting = status.status === "awaiting_confirmation";
  const page = pages(status.current_step);
  const stage = waiting ? 1 : page ? 2 : status.current_step?.startsWith("confirmed") ? 2 : 0;
  const stages = ["Counting the period's orders", "Confirming the report's size", page ? `Reading orders: page ${page.n} of ${page.of}` : "Reading orders", "Saving the report"];
  return (
    <>
      <p className="sub" role="status" aria-live="polite">
        {waiting ? "Waiting for you to confirm the report's size in the chat." : status.current_step ? sentence(status.current_step) : "Starting…"}
      </p>
      {page && <progress className="progress" max={page.of} value={page.n} aria-label="Pages of orders read" />}
      <ol className="steps">
        {stages.map((label, i) => (
          <li key={label} aria-current={i === stage ? "step" : undefined}>
            {i < stage ? "✓ " : i === stage ? "→ " : "· "}
            {label}
          </li>
        ))}
      </ol>
      {status.run_error && <p className="state">A step is being retried: {status.run_error}</p>}
    </>
  );
}

function Finished({ summary, status }: { summary: Summary; status: ReportStatusView | null }) {
  const approval =
    status?.status === "published"
      ? "Approved and published."
      : status?.status === "expired" || status?.status === "refused"
        ? `Built, but not published: ${status.status_reason ?? status.status}.`
        : "Built and saved. A company admin approves it with approve_report before it is published.";
  return (
    <>
      <p className="sub">{approval}</p>
      <dl className="tiles">
        <div className="tile"><dt>Orders</dt><dd>{formatCount(summary.orders)}</dd></div>
        <div className="tile"><dt>Units</dt><dd>{formatCount(summary.units)}</dd></div>
        <div className="tile"><dt>Revenue</dt><dd>{formatRs(summary.revenue)}</dd></div>
        {summary.best && <div className="tile"><dt>Best month</dt><dd>{formatMonth(summary.best.name)}</dd></div>}
      </dl>
      {summary.orders === 0 ? (
        <Empty>No orders in this period.</Empty>
      ) : (
        <>
          {summary.months && <Lines title="Revenue by month" rows={summary.months} month />}
          <Lines title="Top products" rows={summary.products} />
          <Lines title="Top customers" rows={summary.customers} />
        </>
      )}
    </>
  );
}

function Lines({ title, rows, month = false }: { title: string; rows: ReportLine[]; month?: boolean }) {
  if (rows.length === 0) return null;
  return (
    <div className="table-wrap">
      <table>
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{month ? "Month" : "Name"}</th>
            <th scope="col" className="num">Orders</th>
            <th scope="col" className="num">Revenue</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <td>{month ? formatMonth(row.name) : row.name}</td>
              <td className="num">{formatCount(row.orders)}</td>
              <td className="num">{formatRs(row.revenue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function sentence(step: string): string {
  return `${step.charAt(0).toUpperCase()}${step.slice(1)}.`;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
