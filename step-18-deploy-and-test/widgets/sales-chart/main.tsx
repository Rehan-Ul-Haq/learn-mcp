import { StrictMode, useEffect, useId, useState } from "react";
import { createRoot } from "react-dom/client";
import { SUMMARY_GROUPS, type SalesSummaryOutput, salesSummaryOutput, type SummaryGroup } from "../../src/widgets/contracts";
import { formatCount, formatMonth, formatMonthShort, formatPeriod, formatRs } from "../shared/format";
import { Empty, ErrorBox, Waiting } from "../shared/StateViews";
import { parseResult } from "../shared/result";
import { callTool, useWidget } from "../shared/useWidget";
import "../shared/styles.css";

// The sales chart, shown with get_sales_summary's result: the period's totals,
// then the revenue as bars, drawn by hand in SVG (no chart library), with the
// same numbers in a table for anyone who can't see the bars.
//
// The "By month / product / customer" buttons call get_sales_summary again,
// through the host, for the same period.

// Each grouping's label column, as the tool's rows name it.
const LABEL: Record<SummaryGroup, string> = { month: "month", product: "product", customer: "customer" };
const GROUP_TITLE: Record<SummaryGroup, string> = {
  month: "Revenue by month",
  product: "Best-selling products",
  customer: "Biggest customers",
};

interface Bar {
  label: string;
  short: string; // for the axis, where space is short
  revenue: number;
  share: number;
}

function toBars(summary: SalesSummaryOutput): Bar[] {
  const key = LABEL[summary.group_by];
  return summary.rows.map((row) => {
    const raw = String(row[key] ?? "–");
    return {
      label: summary.group_by === "month" ? formatMonth(raw) : raw,
      short: summary.group_by === "month" ? formatMonthShort(raw) : raw,
      revenue: Number(row.revenue ?? 0),
      share: Number(row.revenue_share_pct ?? 0),
    };
  });
}

function SalesChart() {
  const widget = useWidget("Stockroom sales chart");
  const { app, input, result } = widget;
  const [summary, setSummary] = useState<SalesSummaryOutput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!result) return;
    const parsed = parseResult(salesSummaryOutput, result);
    if (parsed.ok) {
      setSummary(parsed.data);
      setError(null);
    } else {
      setError(parsed.message);
    }
  }, [result]);

  async function regroup(group_by: SummaryGroup) {
    if (!app || !summary) return;
    setBusy(true);
    const { from, to } = summary.period;
    const answer = await callTool(app, "get_sales_summary", {
      group_by,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(typeof input?.limit === "number" ? { limit: input.limit } : {}),
    });
    const parsed = parseResult(salesSummaryOutput, answer);
    if (parsed.ok) {
      setSummary(parsed.data);
      setError(null);
    } else {
      setError(parsed.message);
    }
    setBusy(false);
  }

  if (!summary && !error) return <Waiting widget={widget} />;

  const bars = summary ? toBars(summary) : [];
  return (
    <main className="widget" aria-busy={busy}>
      <h1>Sales</h1>
      <p className="sub">{summary ? formatPeriod(summary.period.from, summary.period.to) : ""}</p>

      {error && <ErrorBox title="Couldn't load the sales summary">{error}</ErrorBox>}

      {summary && (
        <>
          <Totals summary={summary} />
          <div className="row" role="group" aria-label="Group the revenue" style={{ margin: "10px 0" }}>
            {SUMMARY_GROUPS.map((group) => (
              <button
                key={group}
                type="button"
                aria-pressed={summary.group_by === group}
                disabled={busy}
                onClick={() => summary.group_by !== group && regroup(group)}
              >
                By {group}
              </button>
            ))}
          </div>
          {bars.length === 0 ? (
            <Empty>No sales in this period.</Empty>
          ) : (
            <Chart title={GROUP_TITLE[summary.group_by]} bars={bars} columns={summary.group_by === "month"} />
          )}
          {summary.truncated && (
            <p className="state">Showing the top {bars.length}. The totals above include every {summary.group_by}.</p>
          )}
          {bars.length > 0 && <NumbersTable summary={summary} bars={bars} />}
        </>
      )}
    </main>
  );
}

function Totals({ summary }: { summary: SalesSummaryOutput }) {
  const { totals } = summary;
  const tiles = [
    ["Orders", formatCount(totals.orders)],
    ["Revenue", formatRs(totals.revenue)],
    ["Average order", formatRs(totals.average_order_value)],
    ["Largest order", formatRs(totals.largest_order)],
  ] as const;
  return (
    <dl className="tiles">
      {tiles.map(([label, value]) => (
        <div key={label} className="tile">
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// Months as columns (time runs left to right); products and customers as
// ranked horizontal bars (long names fit on the left). One colour throughout:
// the bars' length carries the meaning, and the table carries the numbers.
function Chart({ title, bars, columns }: { title: string; bars: Bar[]; columns: boolean }) {
  const titleId = useId();
  const descId = useId();
  const max = Math.max(...bars.map((bar) => bar.revenue), 1);
  const top = bars.reduce((best, bar) => (bar.revenue > best.revenue ? bar : best), bars[0]);
  const description = `${bars.length} bars. Highest: ${top.label}, ${formatRs(top.revenue)}.`;

  if (columns) {
    // A fixed drawing width, close to the frame's real width, so the SVG is
    // scaled by about 1 and the labels stay at their size, whatever the number
    // of months (a narrow drawing stretched wide made the labels huge).
    const width = 640;
    const height = 220;
    const plot = height - 30; // room for the labels below
    const step = width / bars.length;
    // Label every month when there's room (about 56 units each), otherwise every few.
    const every = Math.max(1, Math.ceil(56 / step));
    return (
      <figure className="chart">
        <figcaption id={titleId}>{title}</figcaption>
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} aria-describedby={descId}>
          <desc id={descId}>{description}</desc>
          {bars.map((bar, i) => {
            const h = (bar.revenue / max) * (plot - 16);
            const x = i * step + step * 0.15;
            const barWidth = Math.min(step * 0.7, 48); // not too fat when there are few months
            return (
              <g key={`${bar.label}-${i}`}>
                <rect className="bar" x={x + (step * 0.7 - barWidth) / 2} y={plot - h} width={barWidth} height={h} rx={3}>
                  <title>{`${bar.label}: ${formatRs(bar.revenue)}`}</title>
                </rect>
                {i % every === 0 && (
                  <text className="axis" x={x + step * 0.35} y={plot + 16} textAnchor="middle">
                    {bar.short}
                  </text>
                )}
              </g>
            );
          })}
          <line className="baseline" x1={0} x2={width} y1={plot} y2={plot} />
        </svg>
      </figure>
    );
  }

  const rowHeight = 28;
  const labelWidth = 170;
  const width = 560;
  const height = bars.length * rowHeight + 4;
  const barSpace = width - labelWidth - 110; // room for the amount on the right
  return (
    <figure className="chart">
      <figcaption id={titleId}>{title}</figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} aria-describedby={descId}>
        <desc id={descId}>{description}</desc>
        {bars.map((bar, i) => {
          const y = i * rowHeight + 4;
          const w = Math.max((bar.revenue / max) * barSpace, 2);
          const label = bar.label.length > 24 ? `${bar.label.slice(0, 23)}…` : bar.label;
          return (
            <g key={`${bar.label}-${i}`}>
              <text className="axis" x={labelWidth - 8} y={y + 15} textAnchor="end">
                {label}
              </text>
              <rect className="bar" x={labelWidth} y={y} width={w} height={rowHeight - 8} rx={3}>
                <title>{`${bar.label}: ${formatRs(bar.revenue)}`}</title>
              </rect>
              <text className="value" x={labelWidth + w + 6} y={y + 15}>
                {formatRs(bar.revenue)}
              </text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

// The numbers behind the bars, readable without the chart.
function NumbersTable({ summary, bars }: { summary: SalesSummaryOutput; bars: Bar[] }) {
  return (
    <details>
      <summary>Show the numbers</summary>
      <div className="table-wrap">
        <table>
          <caption>{GROUP_TITLE[summary.group_by]}, amounts in Rs</caption>
          <thead>
            <tr>
              <th scope="col">{summary.group_by[0].toUpperCase() + summary.group_by.slice(1)}</th>
              <th scope="col" className="num">Revenue</th>
              <th scope="col" className="num">Share</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((bar, i) => (
              <tr key={`${bar.label}-${i}`}>
                <th scope="row">{bar.label}</th>
                <td className="num">{formatRs(bar.revenue)}</td>
                <td className="num">{bar.share}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
