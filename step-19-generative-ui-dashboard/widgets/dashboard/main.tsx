import { useEffect, useState } from "react";
import { type DashboardView, dashboardScreen, dashboardView, PERIOD_NAMES, type PeriodName } from "../../src/widgets/contracts";
import { Chart, KpiCard, Report, Table } from "../library";
import { formatMonth, formatMonthShort, formatPeriod } from "../shared/format";
import { mount, Screen } from "../shared/Screen";
import { Empty, ErrorBox, Waiting } from "../shared/StateViews";
import { parseResult, type ToolResult } from "../shared/result";
import { callTool, tellModel, useWidget } from "../shared/useWidget";
import { partsToAskFor, type ScreenPart } from "./parts";
import "../shared/styles.css";

// The dashboard, shown with show_dashboard's result: the parts the model chose,
// drawn with the widget library. This page decides nothing: which parts, their
// order and every figure come from the server.
//
// The period menu calls show_dashboard again, through the host, for the same
// parts, then tells the model what the screen shows now. Without that, "why did
// it drop?" would be answered about the old period.

const PERIOD_LABELS: Record<PeriodName, string> = {
  this_month: "This month", last_month: "Last month", next_month: "Next month",
  this_quarter: "This quarter", last_quarter: "Last quarter", next_quarter: "Next quarter",
  this_year: "This year", last_year: "Last year", custom: "Other dates",
};

interface Shown {
  title: string;
  period: { name: PeriodName; from: string; to: string } | null;
  parts: ScreenPart[];
}

function Dashboard() {
  const widget = useWidget("Stockroom dashboard");
  const { app, input, result } = widget;
  const [shown, setShown] = useState<Shown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Shows a result, or keeps what is there and says why not.
  function show(answer: ToolResult): boolean {
    const parsed = parseResult(dashboardScreen, answer);
    if (!parsed.ok) {
      setError(parsed.message);
      return false;
    }
    const { title, period, parts } = parsed.data;
    setShown({
      title,
      period,
      // Each part on its own: one this page doesn't know mustn't hide the rest.
      parts: parts.map((part) => dashboardView.safeParse(part).data ?? null),
    });
    setError(null);
    return true;
  }

  useEffect(() => {
    if (result) show(result);
  }, [result]);

  async function changePeriod(period: PeriodName) {
    if (!app || !shown) return;
    setBusy(true);
    const answer = await callTool(app, "show_dashboard", { period, parts: partsToAskFor(input, shown.parts) });
    if (show(answer)) await tellModel(app, answer);
    setBusy(false);
  }

  if (!shown) return error ? <Screen><ErrorBox title="Couldn't show the dashboard">{error}</ErrorBox></Screen> : <Waiting widget={widget} />;
  const { title, period, parts } = shown;
  return (
    <Screen title={title} sub={period ? formatPeriod(period.from, period.to) : undefined} busy={busy}>
      {period && (
        <label className="period">
          Period
          <select value={period.name} disabled={busy} onChange={(event) => void changePeriod(event.target.value as PeriodName)}>
            {PERIOD_NAMES.filter((name) => name !== "custom" || period.name === "custom").map((name) => (
              <option key={name} value={name} disabled={name === "custom"}>
                {PERIOD_LABELS[name]}
              </option>
            ))}
          </select>
          <span role="status" aria-live="polite">{busy ? "Loading…" : ""}</span>
        </label>
      )}
      {error && <ErrorBox title="Couldn't change the period">{error}</ErrorBox>}
      {parts.map((part, i) => (
        <Part key={i} part={part} busy={busy} />
      ))}
    </Screen>
  );
}

// One part, drawn by the widget it names.
function Part({ part, busy }: { part: ScreenPart; busy: boolean }) {
  if (part === null) return <Empty>One part can't be shown here. The answer in the chat has it.</Empty>;
  switch (part.type) {
    case "kpi":
      return <KpiCard {...part} busy={busy} />;
    case "chart":
      return <ChartPart part={part} busy={busy} />;
    case "table":
      return <Table {...part} busy={busy} />;
    case "report":
      return <Report {...part} busy={busy} />;
  }
}

function ChartPart({ part, busy }: { part: Extract<DashboardView, { type: "chart" }>; busy: boolean }) {
  const { show, title, note, empty, points } = part;
  const overMonths = show === "trend" || show === "forecast";
  return (
    <Chart
      title={title}
      note={note}
      empty={empty}
      busy={busy}
      kind={overMonths ? "columns" : "bars"}
      points={overMonths ? points.map((point) => ({ ...point, label: formatMonth(point.label), short: formatMonthShort(point.label) })) : points}
      labels={{ point: overMonths ? "Month" : show[0].toUpperCase() + show.slice(1), value: show === "forecast" ? "Sold" : "Revenue" }}
    />
  );
}

mount(<Dashboard />);
