import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { type Format, formatValue } from "../shared/format";
import { Panel, type WidgetProps } from "./Panel";
import { Grid } from "./Table";

export interface Point {
  label: string;
  short?: string; // for the axis, where space is short
  value: number | null; // null: not known yet, such as a month to come
  share?: number; // percent of the whole, shown in the numbers
  context?: boolean; // there to compare with, outside what was asked: drawn paler
  projected?: number; // columns only: an outlined bar beside the real one
}

export interface ChartProps extends WidgetProps {
  // columns: time, left to right. bars: a ranking, with room for long names.
  kind: "columns" | "bars";
  points: Point[];
  format?: Format;
  // What the points and their values are, as headings for the numbers.
  labels: { point: string; value: string };
}

// One amount as bars, drawn by hand in SVG (no chart library), with the same
// numbers in a table for anyone who can't see the bars. One colour throughout:
// length carries the meaning. When to use it: src/widgets/catalog.ts.
export function Chart({ kind, points, format = "money", labels, ...panel }: ChartProps) {
  const id = useId();
  const figure = useRef<HTMLElement>(null);
  const width = useWidth(figure, points.length > 0);
  const Drawing = kind === "columns" ? Columns : Bars;
  return (
    <Panel {...panel} id={id} isEmpty={points.length === 0}>
      <figure className="chart" ref={figure}>
        {points.some((p) => p.projected !== undefined) && (
          <figcaption className="legend">
            <span className="key" /> {labels.value} <span className="key projected" /> Projected
          </figcaption>
        )}
        <Drawing titleId={id} points={points} format={format} width={width} />
      </figure>
      <details>
        <summary>Show the numbers</summary>
        <Grid
          labelledBy={id}
          columns={[
            { key: "label", label: labels.point, wrap: true },
            { key: "value", label: labels.value, format },
            ...(points.some((p) => p.projected !== undefined) ? [{ key: "projected", label: "Projected", format }] : []),
            ...(points.some((p) => p.share !== undefined) ? [{ key: "share", label: "Share", format: "percent" as const }] : []),
          ]}
          rows={points.map(({ label, value, share, projected }) => ({ label, value, share, projected }))}
        />
      </details>
    </Panel>
  );
}

// The chart is drawn at the frame's real width, and again when that changes, so
// the labels keep their size. Scaling one drawing to fit made them unreadable
// on a phone. `drawn` is false while there is no figure to measure.
const FIRST_WIDTH = 640; // until it has been measured
const MIN_WIDTH = 260;
function useWidth(figure: RefObject<HTMLElement | null>, drawn: boolean): number {
  const [width, setWidth] = useState(FIRST_WIDTH);
  useEffect(() => {
    if (!figure.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(Math.round(entry.contentRect.width), MIN_WIDTH)));
    observer.observe(figure.current);
    return () => observer.disconnect();
  }, [figure, drawn]);
  return width;
}

interface DrawingProps {
  width: number;
  titleId: string;
  points: Point[];
  format: Format;
}

// The longest bar's value; at least 1, so that a chart of zeros isn't divided by zero.
const longest = (points: Point[]) => Math.max(...points.flatMap((p) => [p.value ?? 0, p.projected ?? 0]), 1);

function describe(points: Point[], format: Format): string {
  const top = points.reduce((best, p) => ((p.value ?? 0) > (best.value ?? 0) ? p : best), points[0]);
  return `${points.length} ${points.length === 1 ? "bar" : "bars"}. Highest: ${top.label}, ${formatValue(top.value, format)}.`;
}

function Columns({ width, titleId, points, format }: DrawingProps) {
  const descId = useId();
  const max = longest(points);
  const height = 220;
  const plot = height - 30; // room for the labels below
  const step = width / points.length;
  // Label every point when there's room (about 56 units each), otherwise every few.
  const every = Math.max(1, Math.ceil(56 / step));
  const barWidth = Math.min(step * 0.7, 48); // not too fat when there are few
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} aria-describedby={descId}>
      <desc id={descId}>{describe(points, format)}</desc>
      {points.map((point, i) => {
        const middle = (i + 0.5) * step;
        // One bar in the middle, or a pair: the real one, then the projection.
        const pair = point.projected !== undefined;
        const each = pair ? barWidth / 2 - 1 : barWidth;
        const bars = [
          { value: point.value, x: middle - barWidth / 2, className: point.context ? "bar context" : "bar", what: point.label },
          ...(pair ? [{ value: point.projected ?? 0, x: middle + 1, className: "bar projected", what: `${point.label}, projected` }] : []),
        ];
        return (
          <g key={`${point.label}-${i}`}>
            {bars.map(({ value, x, className, what }) => {
              if (value === null) return null;
              const h = Math.max(value / max, 0) * (plot - 16);
              return (
                <rect key={what} className={className} x={x} y={plot - h} width={each} height={h} rx={3}>
                  <title>{`${what}: ${formatValue(value, format)}`}</title>
                </rect>
              );
            })}
            {i % every === 0 && (
              <text className="axis" x={middle} y={plot + 16} textAnchor="middle">
                {point.short ?? point.label}
              </text>
            )}
          </g>
        );
      })}
      <line className="baseline" x1={0} x2={width} y1={plot} y2={plot} />
    </svg>
  );
}

function Bars({ width, titleId, points, format }: DrawingProps) {
  const descId = useId();
  const max = longest(points);
  const rowHeight = 28;
  const labelWidth = Math.min(170, width * 0.34);
  const labelLength = Math.floor(labelWidth / 7); // about 7 units a letter; the full name is in the numbers
  const height = points.length * rowHeight + 4;
  const barSpace = width - labelWidth - 90; // room for the amount on the right
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} aria-describedby={descId}>
      <desc id={descId}>{describe(points, format)}</desc>
      {points.map((point, i) => {
        const y = i * rowHeight + 4;
        const w = Math.max(((point.value ?? 0) / max) * barSpace, 2);
        const label = point.label.length > labelLength ? `${point.label.slice(0, labelLength - 1)}…` : point.label;
        const value = formatValue(point.value, format);
        return (
          <g key={`${point.label}-${i}`}>
            <text className="axis" x={labelWidth - 8} y={y + 15} textAnchor="end">
              {label}
            </text>
            <rect className="bar" x={labelWidth} y={y} width={w} height={rowHeight - 8} rx={3}>
              <title>{`${point.label}: ${value}`}</title>
            </rect>
            <text className="value" x={labelWidth + w + 6} y={y + 15}>
              {value}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
