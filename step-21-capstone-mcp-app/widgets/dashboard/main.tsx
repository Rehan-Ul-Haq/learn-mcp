import { useEffect, useState } from "react";
import { DASHBOARD_PARTS, type DashboardPart, type DashboardView, dashboardScreen, dashboardView } from "../../src/widgets/contracts";
import { Chart, KpiCard, Table } from "../library";
import { formatDay, setCurrency } from "../shared/format";
import { parseResult, type ToolResult } from "../shared/result";
import { mount, Screen } from "../shared/Screen";
import { Empty, ErrorBox, Waiting } from "../shared/StateViews";
import { callTool, tellModel, useWidget } from "../shared/useWidget";
import "../shared/styles.css";

// The dashboard, shown with show_inventory_dashboard's result: the parts the
// model chose, drawn with the widget library. This page decides nothing. Which
// parts, their order, their titles and every figure come from the server.

const PERIODS = [7, 30, 60, 90];

interface Shown {
  as_of: string;
  days: number;
  parts: (DashboardView | null)[]; // null: a part this page doesn't know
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
    const { as_of, days, currency, parts } = parsed.data;
    setCurrency(currency);
    setShown({ as_of, days, parts: parts.map((part) => dashboardView.safeParse(part).data ?? null) });
    setError(null);
    return true;
  }
  useEffect(() => {
    if (result) show(result);
  }, [result]);

  // The same parts again, for other days or with fresh figures. The model hears
  // what the screen shows now, or its next answer would be about the old one.
  async function reload(days: number) {
    if (!app || !shown || busy) return;
    setBusy(true);
    const answer = await callTool(app, "show_inventory_dashboard", { parts: partsAsked(input, shown.parts), days });
    if (show(answer)) await tellModel(app, answer);
    setBusy(false);
  }

  if (!shown) return error ? <Screen><ErrorBox title="Couldn't show the dashboard">{error}</ErrorBox></Screen> : <Waiting widget={widget} />;
  const { as_of, days, parts } = shown;
  return (
    <Screen title="Stockroom dashboard" sub={`As of ${formatDay(as_of)}`} busy={busy}>
      {error && <ErrorBox title="Couldn't refresh the dashboard">{error}</ErrorBox>}
      {parts.map((part, i) => {
        if (part === null) return <Empty key={i}>One part can't be shown here. The answer in the chat has it.</Empty>;
        const { part: name, type, ...view } = part;
        const period = name === "most_used" && app && (
          <label className="period">
            Days
            <select value={days} disabled={busy} onChange={(event) => void reload(Number(event.target.value))}>
              {[...new Set([...PERIODS, days])].sort((a, b) => a - b).map((choice) => (
                <option key={choice} value={choice}>
                  Last {choice} days
                </option>
              ))}
            </select>
          </label>
        );
        switch (part.type) {
          case "kpi":
            return <KpiCard key={name} {...view} figures={part.figures} busy={busy} />;
          case "chart":
            return <Chart key={name} {...view} kind="bars" points={part.points} format={part.format} labels={part.labels} controls={period} busy={busy} />;
          case "table":
            return <Table key={name} {...view} columns={part.columns} rows={part.rows} busy={busy} />;
        }
      })}
      {app && (
        <p className="row">
          <button type="button" disabled={busy} onClick={() => void reload(days)}>
            Refresh
          </button>
          <span className="state" role="status" aria-live="polite">
            {busy ? "Loading…" : ""}
          </span>
        </p>
      )}
    </Screen>
  );
}

// What the model asked for. A host that didn't pass its arguments on leaves only
// what is on the screen, which is the same list.
function partsAsked(input: Record<string, unknown> | null, shown: Shown["parts"]): DashboardPart[] {
  const known = (part: unknown): part is DashboardPart => (DASHBOARD_PARTS as readonly unknown[]).includes(part);
  const asked = Array.isArray(input?.parts) ? input.parts.filter(known) : [];
  return asked.length > 0 ? asked : shown.flatMap((view) => (view ? [view.part] : []));
}

mount(<Dashboard />);
