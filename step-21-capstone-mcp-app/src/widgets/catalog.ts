// The five widgets every Stockroom screen is built from, and when to use each.
//
// The code that draws them is in widgets/library/. This file is what the model
// is told about them. A model sees tool definitions, never React components,
// so these words only help it once they are in a tool's description or input
// schema: describeWidget() gives them in one form, wherever they are needed.
//
// Each entry says what the widget shows, when it is the right choice, and when
// another one is better, by name: two widgets that sound alike are what makes a
// model pick the wrong one.
//
// Like the rest of src/widgets/, this imports nothing from the server.

export const WIDGET_KINDS = ["kpi", "table", "chart", "form", "report"] as const;
export type WidgetKind = (typeof WIDGET_KINDS)[number];

export interface CatalogEntry {
  name: string;
  // The component in widgets/library/ that draws it.
  component: string;
  shows: string;
  useWhen: string;
  insteadUse: string;
}

export const CATALOG: Record<WidgetKind, CatalogEntry> = {
  kpi: {
    name: "KPI card",
    component: "KpiCard",
    shows: "a few headline figures for one period, such as stock value, items running low and orders waiting",
    useWhen: "the user asks how things are going, or wants a total or a single figure",
    insteadUse: "chart to show how a figure changes or what it is made of",
  },
  table: {
    name: "Table",
    component: "Table",
    shows: "exact rows with several details each, such as products and their stock, or purchase orders",
    useWhen: "the user wants to see, find, check or act on individual items",
    insteadUse: "chart to compare sizes at a glance, or kpi for a total",
  },
  chart: {
    name: "Chart",
    component: "Chart",
    shows: "one amount as bars: over time, or ranked by product, supplier or category",
    useWhen: "the user asks about a trend, a comparison, a ranking or a share",
    insteadUse: "table when the exact details of each item matter, or kpi for one figure",
  },
  form: {
    name: "Form",
    component: "Form",
    shows: "fields the user fills in and saves themselves, such as a purchase order",
    useWhen: "the user wants to enter or check something before it is saved",
    insteadUse: "table to look at what is already saved: a form changes data, every other widget only shows it",
  },
  report: {
    name: "Report",
    component: "Report",
    shows: "a longer piece of work, such as a check of the whole stockroom: its progress, then its results in one place",
    useWhen: "the user asks for a report, or whether work running in the background has finished",
    insteadUse: "kpi and chart for a quick question that can be answered at once",
  },
};

// One entry as a sentence or two for the model.
export function describeWidget(kind: WidgetKind): string {
  const { name, shows, useWhen, insteadUse } = CATALOG[kind];
  return `${name}: ${shows}. Use it when ${useWhen}. Instead use ${insteadUse}.`;
}
