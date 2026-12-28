// The widget library: five widgets, one set of basic props (Panel.tsx) and one
// theme (../shared/styles.css). What each is for: src/widgets/catalog.ts.
export { Chart, type ChartProps, type Point } from "./Chart";
export { DateField, FieldGroup, Form, type FormProps, NumberField, SelectField, TextField } from "./Form";
export { type Figure, KpiCard } from "./KpiCard";
export type { WidgetProps } from "./Panel";
export { type Progress, Report, type ReportProps } from "./Report";
export { type Column, type Row, Table, type TableProps } from "./Table";
