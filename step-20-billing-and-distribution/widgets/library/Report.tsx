import { useId } from "react";
import { ErrorBox } from "../shared/StateViews";
import { type Figure, Figures } from "./KpiCard";
import { Panel, type WidgetProps } from "./Panel";
import { Table, type TableProps } from "./Table";

export interface Progress {
  message: string;
  // How far it has got, when that can be counted: pages read, rows saved.
  done?: { count: number; of: number; label: string };
  // The stages in order, and which one it is on.
  stages?: { labels: string[]; current: number };
  // A step that failed and is being tried again.
  retrying?: string | null;
}

export interface ReportProps extends WidgetProps {
  // While the work is running.
  progress?: Progress;
  // It ended without a result, and why.
  problem?: { title: string; reason: string };
  // The results: headline figures, then tables. A table with no rows is left out.
  figures?: Figure[];
  tables?: TableProps[];
}

// Work that takes a while: its progress, then its results. It draws the results
// with the library's own KPI tiles and tables. When to use it: src/widgets/catalog.ts.
export function Report({ progress, problem, figures = [], tables = [], ...panel }: ReportProps) {
  const id = useId();
  const filled = tables.filter((table) => table.rows.length > 0);
  // Figures of zero with no rows under them still need the empty message.
  const nothing = !progress && !problem && filled.length === 0;
  return (
    <Panel {...panel} id={id} isEmpty={nothing && figures.length === 0}>
      {problem && <ErrorBox title={problem.title}>{problem.reason}</ErrorBox>}
      {progress && <ProgressView progress={progress} />}
      {figures.length > 0 && <Figures figures={figures} />}
      {nothing && panel.empty && <p className="state">{panel.empty}</p>}
      {filled.map((table) => (
        <Table key={table.title} {...table} />
      ))}
    </Panel>
  );
}

function ProgressView({ progress: { message, done, stages, retrying } }: { progress: Progress }) {
  return (
    <>
      <p className="state" role="status" aria-live="polite">
        {message}
      </p>
      {done && <progress className="progress" max={done.of} value={done.count} aria-label={done.label} />}
      {stages && (
        <ol className="steps">
          {stages.labels.map((label, i) => (
            <li key={label} aria-current={i === stages.current ? "step" : undefined}>
              {i < stages.current ? "✓ " : i === stages.current ? "→ " : "· "}
              {label}
            </li>
          ))}
        </ol>
      )}
      {retrying && <p className="state">A step is being retried: {retrying}</p>}
    </>
  );
}
