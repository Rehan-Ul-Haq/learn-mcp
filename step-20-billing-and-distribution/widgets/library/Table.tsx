import { useId } from "react";
import { type Format, formatValue, type Value } from "../shared/format";
import { Panel, type WidgetProps } from "./Panel";

export interface Column {
  key: string; // the field of each row
  label: string;
  format?: Format;
  // Long names wrap instead of pushing the numbers off a narrow chat.
  wrap?: boolean;
}
export type Row = Record<string, Value>;

export interface TableProps extends WidgetProps {
  // The first column names the row, for screen readers too.
  columns: Column[];
  rows: Row[];
  // A last line, under the last column. The server's figure, not a sum made here.
  total?: { label: string; value: Value; format?: Format };
}

// Exact rows. When to use it: src/widgets/catalog.ts.
export function Table({ columns, rows, total, ...panel }: TableProps) {
  const id = useId();
  return (
    <Panel {...panel} id={id} isEmpty={rows.length === 0}>
      <Grid labelledBy={id} columns={columns} rows={rows} total={total} />
    </Panel>
  );
}

const isNumber = (format?: Format) => format === "money" || format === "count" || format === "percent";

// The <table> alone, for Chart's "Show the numbers". Every value is drawn as
// text: React escapes it, so a customer name holding page code can't run.
export function Grid({ labelledBy, columns, rows, total }: { labelledBy: string } & Pick<TableProps, "columns" | "rows" | "total">) {
  const className = ({ format, wrap }: Column) => (isNumber(format) ? "num" : wrap ? "wrap" : undefined);
  return (
    <div className="table-wrap">
      <table aria-labelledby={labelledBy}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} scope="col" className={isNumber(column.format) ? "num" : undefined}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {/* The index is part of the key: two customers may share a name. */}
          {rows.map((row, i) => (
            <tr key={`${row[columns[0].key]}-${i}`}>
              {columns.map((column, c) => {
                const value = formatValue(row[column.key], column.format);
                return c === 0 ? (
                  <th key={column.key} scope="row" className={className(column)}>
                    {value}
                  </th>
                ) : (
                  <td key={column.key} className={className(column)}>
                    {value}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        {total && (
          <tfoot>
            <tr>
              <th scope="row" colSpan={columns.length - 1}>
                {total.label}
              </th>
              <td className="num">
                <strong>{formatValue(total.value, total.format)}</strong>
              </td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
