import { type ReactNode, useState } from "react";
import { CATALOG, describeWidget, WIDGET_KINDS, type WidgetKind } from "../../src/widgets/catalog";
import { Chart, DateField, FieldGroup, Form, KpiCard, NumberField, Report, SelectField, Table } from "../library";
import { formatMonth, formatMonthShort } from "../shared/format";
import { mount } from "../shared/Screen";
import { BY_SUPPLIER, RECEIVED_BY_MONTH, STOCK } from "./fixtures";
import "../shared/styles.css";
import "./gallery.css";

// The library on one page (npm run widgets:preview):
// every widget in every state, with its catalogue entry. Add ?theme=dark for the
// dark theme and ?width=360 for a phone.

const options = new URLSearchParams(location.search);
document.documentElement.dataset.theme = options.get("theme") === "dark" ? "dark" : "light";
const width = Number(options.get("width")) || 680;

const EXAMPLES: Record<WidgetKind, [state: string, widget: ReactNode][]> = {
  kpi: [
    [
      "with context, and a missing figure",
      <KpiCard
        title="The stockroom today"
        note="Stock value is an estimate"
        figures={[
          { label: "Stock value", value: 1_284_350, format: "money", detail: "at each supplier's current cost" },
          { label: "Running low", value: 14, format: "count", detail: "3 are out of stock" },
          { label: "Delivered on time", value: 86, format: "percent" },
          { label: "Largest open order", value: null, format: "money" },
        ]}
      />,
    ],
    ["empty", <KpiCard title="The stockroom today" empty="No products yet." figures={[]} />],
  ],
  table: [
    [
      "with a total, and a name that holds page code",
      <Table
        title="Running low"
        note="Lowest first"
        columns={[
          { key: "code", label: "Code" },
          { key: "product", label: "Product", wrap: true },
          { key: "supplier", label: "Supplier", wrap: true },
          { key: "on_hand", label: "On hand", format: "count" },
          { key: "value", label: "Value", format: "money" },
        ]}
        rows={STOCK}
        total={{ label: "Together", value: 105_100, format: "money" }}
      />,
    ],
    ["empty", <Table title="Running low" empty="Nothing is running low." columns={[{ key: "product", label: "Product" }]} rows={[]} />],
  ],
  chart: [
    [
      "columns, over time",
      <Chart
        title="Goods received by month"
        kind="columns"
        points={RECEIVED_BY_MONTH.map(({ month, value }) => ({ label: formatMonth(month), short: formatMonthShort(month), value }))}
        labels={{ point: "Month", value: "Received" }}
      />,
    ],
    [
      "bars, a ranking, with controls",
      <Chart
        title="Biggest suppliers"
        note="Showing the top 3."
        controls={<><button type="button" aria-pressed>By supplier</button><button type="button">By product</button></>}
        kind="bars"
        points={BY_SUPPLIER.map(({ supplier, value, share }) => ({ label: supplier, value, share }))}
        labels={{ point: "Supplier", value: "Ordered" }}
      />,
    ],
    ["empty", <Chart title="Goods received by month" empty="Nothing was received in this period." kind="columns" points={[]} labels={{ point: "Month", value: "Received" }} />],
  ],
  form: [
    ["something still missing", <SampleForm />],
    ["refused by the server", <SampleForm error />],
    ["saving", <SampleForm busy />],
    ["empty", <Form title="New purchase order" empty="Your company has no products yet." problems={[]} save={{ label: "Save", busyLabel: "Saving…", onSave: () => {} }} />],
  ],
  report: [
    [
      "in progress, with a retry",
      <Report
        title="Stock count"
        note="Started at 14:02"
        busy
        progress={{
          message: "Checking counts: 120 of 200 rows.",
          done: { count: 120, of: 200, label: "Rows checked" },
          stages: { labels: ["Checking the file", "Comparing counts", "Finished"], current: 1 },
          retrying: "the database didn't answer",
        }}
      />,
    ],
    [
      "finished",
      <Report
        title="Stock count"
        note="Finished."
        figures={[
          { label: "Products counted", value: 200, format: "count" },
          { label: "Difference", value: -4_200, format: "money" },
        ]}
        tables={[
          { title: "Biggest differences", columns: [{ key: "product", label: "Product", wrap: true }, { key: "value", label: "Value", format: "money" }], rows: STOCK },
        ]}
      />,
    ],
    ["ended without a result", <Report title="Stock count" problem={{ title: "The count was cancelled", reason: "Nobody confirmed it within 24 hours." }} />],
    ["empty", <Report title="Your latest count" empty="You haven't counted anything yet." />],
  ],
};

function SampleForm({ busy = false, error = false }: { busy?: boolean; error?: boolean }) {
  const [supplier, setSupplier] = useState(busy || error ? "a" : "");
  const [quantity, setQuantity] = useState("10");
  const [date, setDate] = useState("");
  return (
    <Form
      title="New purchase order"
      note="Nothing is saved until you press Save."
      busy={busy}
      problems={supplier ? [] : ["choose a supplier"]}
      error={error ? { title: "The order wasn't saved", message: 'Your company has no product with the code "HNG-999".' } : null}
      save={{ label: "Save order", busyLabel: "Saving…", onSave: () => {} }}
      summary={<>Estimated total: <strong>PKR 18,300</strong></>}
    >
      <FieldGroup title="Supplier and date">
        <div className="row">
          <SelectField label="Supplier" value={supplier} onChange={setSupplier} placeholder="Choose a supplier…" options={[{ value: "a", label: "Lahore Hardware House" }]} />
          <NumberField label="Quantity" value={quantity} onChange={setQuantity} min={1} max={10_000} />
          <DateField label="Expected" value={date} onChange={setDate} min="2026-10-01" max="2026-12-25" />
        </div>
      </FieldGroup>
    </Form>
  );
}

mount(
  <div className="gallery" style={{ maxWidth: width }}>
    {WIDGET_KINDS.map((kind) => (
      <section key={kind}>
        <h1>{CATALOG[kind].name}</h1>
        <p className="sub">{describeWidget(kind)}</p>
        {EXAMPLES[kind].map(([state, widget]) => (
          <div key={state} className="example">
            <p className="state">{state}</p>
            <div className="frame widget">{widget}</div>
          </div>
        ))}
      </section>
    ))}
  </div>,
);
