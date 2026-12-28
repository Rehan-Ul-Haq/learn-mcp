// The widget library: each widget drawn to HTML, in the states it can
// be in, and the catalogue that tells the model when to use which. No browser:
// how they look, and what a click does, is checked in the preview
// (npm run widgets:preview).

import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CATALOG, describeWidget, WIDGET_KINDS } from "../src/widgets/catalog";
import { formatValue } from "../widgets/shared/format";

// Loaded as a glob because this folder's tsconfig has no JSX (the widgets have
// their own), so the props aren't type-checked here; `tsc -p widgets` does that
// for the real screens.
type AnyWidget = FunctionComponent<any>;
const library = import.meta.glob("../widgets/library/index.ts", { eager: true })["../widgets/library/index.ts"] as Record<string, AnyWidget>;
const draw = (component: string, props: object, children?: string) => renderToStaticMarkup(createElement(library[component], props, children));

const HOSTILE = '<img src=x onerror="alert(1)">';
const save = { label: "Save", busyLabel: "Saving…", onSave: () => {} };

// The least each widget needs to show something, and to have nothing to show.
const FILLED: Record<string, [props: object, children?: string]> = {
  KpiCard: [{ figures: [{ label: "Revenue", value: 1500, format: "money" }] }],
  Table: [{ columns: [{ key: "name", label: "Name" }], rows: [{ name: "Hinge" }] }],
  Chart: [{ kind: "bars", points: [{ label: "Hinge", value: 5 }], labels: { point: "Product", value: "Revenue" } }],
  Form: [{ problems: [], save }, "a field"],
  Report: [{ figures: [{ label: "Orders", value: 3, format: "count" }] }],
};
const NOTHING: Record<string, object> = {
  KpiCard: { figures: [] },
  Table: { columns: [{ key: "name", label: "Name" }], rows: [] },
  Chart: { kind: "columns", points: [], labels: { point: "Month", value: "Revenue" } },
  Form: { problems: [], save },
  Report: {},
};
const COMPONENTS = WIDGET_KINDS.map((kind) => CATALOG[kind].component);

describe("the catalogue", () => {
  it("has the five widgets, each with a component of its own in the library", () => {
    expect([...COMPONENTS].sort()).toEqual(["Chart", "Form", "KpiCard", "Report", "Table"]);
    for (const component of COMPONENTS) expect(library[component], component).toBeTypeOf("function");
  });

  it("says for each when to use it, and names a different widget to use instead", () => {
    for (const kind of WIDGET_KINDS) {
      const text = describeWidget(kind);
      expect(text, kind).toContain(CATALOG[kind].name);
      const others = WIDGET_KINDS.filter((other) => other !== kind && new RegExp(`\\b${other}\\b`).test(CATALOG[kind].insteadUse));
      expect(others, kind).not.toHaveLength(0);
      // It goes into the model's context on every conversation, so it stays short.
      expect(text.length, kind).toBeLessThan(400);
    }
    expect(new Set(WIDGET_KINDS.map((kind) => CATALOG[kind].useWhen)).size).toBe(WIDGET_KINDS.length);
  });
});

describe.each(COMPONENTS)("%s, like every widget", (component) => {
  const [filled, children] = FILLED[component];

  it("shows its title, note and controls the same way", () => {
    const html = draw(component, { ...filled, title: "My title", note: "My note", controls: createElement("button", null, "Regroup") }, children);
    const id = /<section class="panel" aria-labelledby="([^"]+)" aria-busy="false">/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`<h2 id="${id}">My title</h2><p class="sub">My note</p><div class="row controls"><button>Regroup</button></div>`);
  });

  it("can be the whole screen, and says when it is busy", () => {
    const html = draw(component, { ...filled, title: "My title", level: 1, busy: true }, children);
    expect(html).toMatch(/<h1 [^>]*>My title<\/h1>/);
    expect(html).toContain('aria-busy="true"');
  });

  it("says so when there is nothing to show, instead of a blank space", () => {
    expect(draw(component, { ...NOTHING[component], title: "T", empty: "No stock yet." })).toContain('<p class="state">No stock yet.</p>');
    expect(draw(component, { ...NOTHING[component], title: "T" })).toContain("Nothing to show.");
  });

  it("shows other people's text as text, never as page code", () => {
    const hostile = { title: HOSTILE, note: HOSTILE, empty: HOSTILE };
    expect(draw(component, { ...filled, ...hostile }, children)).not.toContain("<img");
    expect(draw(component, { ...NOTHING[component], ...hostile })).not.toContain("<img");
  });
});

describe("KpiCard", () => {
  it("writes each figure in its own format, a dash for a missing one, and its context", () => {
    const html = draw("KpiCard", {
      title: "Totals",
      figures: [
        { label: "Revenue", value: 1284350, format: "money", detail: "up 12% on June" },
        { label: "Average", value: null, format: "money" },
      ],
    });
    expect(html).toContain('<dt>Revenue</dt><dd>PKR 1,284,350</dd><dd class="detail">up 12% on June</dd>');
    expect(html).toContain("<dt>Average</dt><dd>–</dd>");
  });
});

describe("Table", () => {
  const columns = [{ key: "name", label: "Name", wrap: true }, { key: "units", label: "Units", format: "count" }, { key: "total", label: "Total", format: "money" }];

  it("names each row by its first column, lines up numbers, and keeps two rows with one name", () => {
    const html = draw("Table", { title: "T", columns, rows: [{ name: "Hinge", units: 1200, total: 5 }, { name: "Hinge", units: 0, total: null }] });
    expect(html.match(/<th scope="row" class="wrap">Hinge<\/th>/g)).toHaveLength(2);
    expect(html).toContain('<td class="num">1,200</td><td class="num">PKR 5</td>');
    expect(html).toContain('<td class="num">0</td><td class="num">–</td>');
  });

  it("draws a hostile name in a row as text", () => {
    const html = draw("Table", { title: "T", columns, rows: [{ name: HOSTILE, units: 1, total: 1 }] });
    expect(html).toContain("&lt;img src=x");
    expect(html).not.toContain("<img");
  });

  it("puts a total under the last column", () => {
    const html = draw("Table", { title: "T", columns, rows: [{ name: "Hinge", units: 1, total: 5 }], total: { label: "Total", value: 5, format: "money" } });
    expect(html).toContain('<th scope="row" colSpan="2">Total</th><td class="num"><strong>PKR 5</strong></td>');
  });
});

describe("Chart", () => {
  const labels = { point: "Product", value: "Revenue" };
  const heights = (html: string, side: "width" | "height") => [...html.matchAll(/<rect class="bar"[^>]*>/g)].map(([rect]) => Number(new RegExp(` ${side}="([^"]+)"`).exec(rect)?.[1]));

  it.each([["columns", "height"], ["bars", "width"]] as const)("%s: a bar's length follows its value", (kind, side) => {
    const points = [{ label: "A", value: 100 }, { label: "B", value: 50 }];
    const [a, b] = heights(draw("Chart", { title: "T", kind, points, labels }), side);
    expect(b / a).toBeCloseTo(0.5);
  });

  it("draws zeros without dividing by zero", () => {
    for (const kind of ["columns", "bars"]) {
      const html = draw("Chart", { title: "T", kind, points: [{ label: "A", value: 0 }], labels });
      expect(html).not.toMatch(/NaN|Infinity/);
    }
  });

  it("says in words what the bars show, and gives the full names and numbers in a table", () => {
    const long = "A very long customer name that doesn't fit beside the bar";
    const html = draw("Chart", { title: "T", kind: "bars", points: [{ label: long, value: 9000, share: 90 }, { label: HOSTILE, value: 1000, share: 10 }], labels });
    expect(html).toContain("2 bars. Highest: A very long");
    expect(html).toContain("Show the numbers");
    expect(html).toContain('<td class="num">PKR 9,000</td><td class="num">90%</td>');
    expect(html).not.toContain("<img");
  });

  it("draws a projection beside the real bar, outlined, and no bar for a month to come", () => {
    const points = [{ label: "Jul", value: 100, projected: 50 }, { label: "Aug", value: null, projected: 50 }];
    const html = draw("Chart", { title: "T", kind: "columns", points, labels: { point: "Month", value: "Sold" } });
    expect(html.match(/<rect class="bar"/g)).toHaveLength(1);
    expect(html.match(/<rect class="bar projected"/g)).toHaveLength(2);
    expect(html).toContain('<td class="num">–</td><td class="num">PKR 50</td>');
    expect(html).toMatch(/legend.*Sold.*Projected/);
  });

  it("draws a month outside the period paler", () => {
    const html = draw("Chart", { title: "T", kind: "columns", points: [{ label: "Jun", value: 1, context: true }, { label: "Jul", value: 2 }], labels });
    expect(html.match(/<rect class="bar context"/g)).toHaveLength(1);
  });

  it("leaves out the share column when there are no shares", () => {
    expect(draw("Chart", { title: "T", kind: "columns", points: [{ label: "A", value: 1 }], labels })).not.toContain("Share");
  });
});

describe("Form", () => {
  it("can be saved only when nothing is missing, and says what is", () => {
    const missing = draw("Form", { title: "T", problems: ["choose a customer", "choose a product"], save }, "fields");
    expect(missing).toContain('<button type="button" class="primary" disabled="">Save</button>');
    expect(missing).toContain("To save: choose a customer; choose a product.");
    expect(draw("Form", { title: "T", problems: [], save }, "fields")).toContain('<button type="button" class="primary">Save</button>');
  });

  it("turns every field and button off while it saves, so it can't be sent twice", () => {
    const html = draw("Form", { title: "T", problems: [], save, busy: true }, "fields");
    expect(html).toContain('<fieldset class="plain" disabled="">');
    expect(html).toContain("Saving…");
  });

  it("shows why the server refused it", () => {
    const html = draw("Form", { title: "T", problems: [], save, error: { title: "The order wasn't saved", message: "No product named X." } }, "fields");
    expect(html).toMatch(/role="alert".*The order wasn&#x27;t saved.*No product named X\./);
  });
});

describe("Report", () => {
  const table = (title: string, rows: object[]) => ({ title, columns: [{ key: "name", label: "Name" }], rows });

  it("shows progress in words and as a bar, and marks the stage it is on", () => {
    const html = draw("Report", {
      title: "T",
      progress: { message: "Reading orders.", done: { count: 2, of: 4, label: "Pages" }, stages: { labels: ["Count", "Read", "Save"], current: 1 }, retrying: "timeout" },
    });
    expect(html).toContain('<progress class="progress" max="4" value="2" aria-label="Pages">');
    expect(html).toContain('<li>✓ Count</li><li aria-current="step">→ Read</li><li>· Save</li>');
    expect(html).toContain("A step is being retried: timeout");
    expect(html).not.toContain("Nothing to show");
  });

  it("shows why it ended without a result", () => {
    expect(draw("Report", { title: "T", problem: { title: "The report was cancelled", reason: "Nobody confirmed it." } })).toMatch(/role="alert".*was cancelled.*Nobody confirmed it\./);
  });

  it("shows its figures and tables, and leaves out a table with no rows", () => {
    const html = draw("Report", { title: "T", empty: "No orders.", figures: [{ label: "Orders", value: 1 }], tables: [table("Top products", [{ name: "Hinge" }]), table("Top customers", [])] });
    expect(html).toContain("Top products");
    expect(html).not.toContain("Top customers");
    expect(html).not.toContain("No orders.");
  });

  it("says a period had nothing in it, beside its zeros", () => {
    const html = draw("Report", { title: "T", empty: "No orders.", figures: [{ label: "Orders", value: 0, format: "count" }], tables: [] });
    expect(html).toContain("<dt>Orders</dt><dd>0</dd>");
    expect(html).toContain("No orders.");
  });
});

describe("formatValue: one way to write each kind of value", () => {
  it("formats by kind, and shows a dash for anything missing", () => {
    expect([formatValue(1500, "money"), formatValue(1500, "count"), formatValue(12.5, "percent"), formatValue("2026-08", "month"), formatValue("Hinge")]).toEqual(["PKR 1,500", "1,500", "12.5%", "Aug 2026", "Hinge"]);
    expect([formatValue(null, "money"), formatValue(undefined), formatValue(""), formatValue(Number.NaN, "count")]).toEqual(["–", "–", "–", "–"]);
    expect(formatValue(0, "money")).toBe("PKR 0");
  });
});
