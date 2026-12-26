import { useId } from "react";
import { type Format, formatValue, type Value } from "../shared/format";
import { Panel, type WidgetProps } from "./Panel";

export interface Figure {
  label: string;
  value: Value;
  format?: Format;
  // A few words that put the figure in context, such as "up 12% on June".
  detail?: string;
}

// Headline figures for one period. When to use it: src/widgets/catalog.ts.
export function KpiCard({ figures, ...panel }: WidgetProps & { figures: Figure[] }) {
  const id = useId();
  return (
    <Panel {...panel} id={id} isEmpty={figures.length === 0}>
      <Figures figures={figures} />
    </Panel>
  );
}

// The tiles alone, for Report, which has a title of its own.
export function Figures({ figures }: { figures: Figure[] }) {
  return (
    <dl className="tiles">
      {figures.map(({ label, value, format, detail }) => (
        <div key={label} className="tile">
          <dt>{label}</dt>
          <dd>{formatValue(value, format)}</dd>
          {detail && <dd className="detail">{detail}</dd>}
        </div>
      ))}
    </dl>
  );
}
