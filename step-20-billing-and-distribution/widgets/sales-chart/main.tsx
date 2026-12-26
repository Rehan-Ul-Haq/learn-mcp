import { useEffect, useState } from "react";
import { SUMMARY_GROUPS, type SalesSummaryOutput, salesSummaryOutput, type SummaryGroup } from "../../src/widgets/contracts";
import { Chart, KpiCard, type Point } from "../library";
import { formatMonth, formatMonthShort, formatPeriod } from "../shared/format";
import { mount, Screen } from "../shared/Screen";
import { ErrorBox, Waiting } from "../shared/StateViews";
import { parseResult } from "../shared/result";
import { callTool, tellModel, useWidget } from "../shared/useWidget";
import "../shared/styles.css";

// The sales chart, shown with get_sales_summary's result: the period's totals
// in a KPI card, then the revenue as a chart. Both come from ../library/.
//
// The "By month / product / customer" buttons call get_sales_summary again,
// through the host, for the same period.

const GROUP_TITLE: Record<SummaryGroup, string> = {
  month: "Revenue by month",
  product: "Best-selling products",
  customer: "Biggest customers",
};

// Each row holds its group's name under the group's own word: row.month, row.product...
function toPoints({ group_by, rows }: SalesSummaryOutput): Point[] {
  return rows.map((row) => {
    const name = String(row[group_by] ?? "–");
    const isMonth = group_by === "month";
    return {
      label: isMonth ? formatMonth(name) : name,
      short: isMonth ? formatMonthShort(name) : undefined,
      value: Number(row.revenue ?? 0),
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
      await tellModel(app, answer);
    } else {
      setError(parsed.message);
    }
    setBusy(false);
  }

  if (!summary && !error) return <Waiting widget={widget} />;

  return (
    <Screen title="Sales" sub={summary ? formatPeriod(summary.period.from, summary.period.to) : undefined} busy={busy}>
      {error && <ErrorBox title="Couldn't load the sales summary">{error}</ErrorBox>}
      {summary && <Summary summary={summary} busy={busy} onRegroup={(group) => void regroup(group)} />}
    </Screen>
  );
}

function Summary({ summary, busy, onRegroup }: { summary: SalesSummaryOutput; busy: boolean; onRegroup: (group: SummaryGroup) => void }) {
  const { group_by, totals, truncated } = summary;
  const points = toPoints(summary);
  return (
    <>
      <KpiCard
        title="Totals"
        figures={[
          { label: "Orders", value: totals.orders, format: "count" },
          { label: "Revenue", value: totals.revenue, format: "money" },
          { label: "Average order", value: totals.average_order_value, format: "money" },
          { label: "Largest order", value: totals.largest_order, format: "money" },
        ]}
      />
      <Chart
        title={GROUP_TITLE[group_by]}
        note={truncated ? `Showing the top ${points.length}. The totals above include every ${group_by}.` : undefined}
        empty="No sales in this period."
        busy={busy}
        controls={SUMMARY_GROUPS.map((group) => (
          <button key={group} type="button" aria-pressed={group_by === group} disabled={busy} onClick={() => group_by !== group && onRegroup(group)}>
            By {group}
          </button>
        ))}
        kind={group_by === "month" ? "columns" : "bars"}
        points={points}
        labels={{ point: group_by[0].toUpperCase() + group_by.slice(1), value: "Revenue" }}
      />
    </>
  );
}

mount(<SalesChart />);
