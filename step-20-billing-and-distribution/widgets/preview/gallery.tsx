import { type ReactNode, useState } from "react";
import { CATALOG, describeWidget, WIDGET_KINDS, type WidgetKind } from "../../src/widgets/catalog";
import { Chart, DateField, FieldGroup, Form, KpiCard, NumberField, Report, SelectField, Table } from "../library";
import { formatMonth, formatMonthShort } from "../shared/format";
import { mount } from "../shared/Screen";
import { ORDERS_PAGE_1, SAVED_REPORT, SUMMARIES } from "./fixtures";
import "../shared/styles.css";
import "./gallery.css";

// The library on one page (npm run widgets:preview, then /preview/gallery.html):
// every widget in every state, with its catalogue entry. Add ?theme=dark for the
// dark theme and ?width=360 for a phone. The preview next door shows the real
// screens in a host.

const options = new URLSearchParams(location.search);
document.documentElement.dataset.theme = options.get("theme") === "dark" ? "dark" : "light";
const width = Number(options.get("width")) || 680;

const EXAMPLES: Record<WidgetKind, [state: string, widget: ReactNode][]> = {
  kpi: [
    [
      "with context, and a missing figure",
      <KpiCard
        title="Last quarter"
        note="2026-07-01 to 2026-09-30"
        figures={[
          { label: "Revenue", value: 1_284_350, format: "money", detail: "up 12.5% on April to June" },
          { label: "Orders", value: 110, format: "count", detail: "down 3% on April to June" },
          { label: "Share of target", value: 86, format: "percent" },
          { label: "Largest order", value: null, format: "money" },
        ]}
      />,
    ],
    ["empty", <KpiCard title="Last quarter" empty="No sales in this period." figures={[]} />],
  ],
  table: [
    [
      "with a total, and a name that holds page code",
      <Table
        title="Recent orders"
        note="Newest first"
        columns={[
          { key: "order_no", label: "Order" },
          { key: "customer", label: "Customer", wrap: true },
          { key: "units", label: "Units", format: "count" },
          { key: "total", label: "Total", format: "money" },
        ]}
        rows={ORDERS_PAGE_1.orders}
        total={{ label: "Together", value: 76_360, format: "money" }}
      />,
    ],
    ["empty", <Table title="Your draft order" empty="Your draft is empty." columns={[{ key: "product", label: "Product" }]} rows={[]} />],
  ],
  chart: [
    [
      "columns, over time",
      <Chart
        title="Revenue by month"
        kind="columns"
        points={SUMMARIES.month.rows.map((row) => ({ label: formatMonth(String(row.month)), short: formatMonthShort(String(row.month)), value: Number(row.revenue) }))}
        labels={{ point: "Month", value: "Revenue" }}
      />,
    ],
    [
      "bars, a ranking, with controls",
      <Chart
        title="Biggest customers"
        note="Showing the top 3."
        controls={<><button type="button" aria-pressed>By customer</button><button type="button">By product</button></>}
        kind="bars"
        points={SUMMARIES.customer.rows.map((row) => ({ label: String(row.customer), value: Number(row.revenue), share: Number(row.revenue_share_pct) }))}
        labels={{ point: "Customer", value: "Revenue" }}
      />,
    ],
    ["empty", <Chart title="Revenue by month" empty="No sales in this period." kind="columns" points={[]} labels={{ point: "Month", value: "Revenue" }} />],
  ],
  form: [
    ["something still missing", <SampleForm />],
    ["refused by the server", <SampleForm error />],
    ["saving", <SampleForm busy />],
    ["empty", <Form title="New order" empty="Your company has no products yet." problems={[]} save={{ label: "Save", busyLabel: "Saving…", onSave: () => {} }} />],
  ],
  report: [
    [
      "in progress, with a retry",
      <Report
        title="Bulk import"
        note="Started at 14:02"
        busy
        progress={{
          message: "Saving orders: 120 of 200 rows.",
          done: { count: 120, of: 200, label: "Rows saved" },
          stages: { labels: ["Checking the file", "Saving orders", "Finished"], current: 1 },
          retrying: "the database didn't answer",
        }}
      />,
    ],
    [
      "finished",
      <Report
        title="Sales report"
        note="Built and saved."
        figures={[
          { label: "Orders", value: SAVED_REPORT.orders, format: "count" },
          { label: "Revenue", value: SAVED_REPORT.revenue, format: "money" },
        ]}
        tables={[
          { title: "Top products", columns: [{ key: "name", label: "Name", wrap: true }, { key: "revenue", label: "Revenue", format: "money" }], rows: SAVED_REPORT.products },
        ]}
      />,
    ],
    ["ended without a result", <Report title="Sales report" problem={{ title: "The report was cancelled", reason: "Nobody confirmed it within 24 hours." }} />],
    ["empty", <Report title="Your latest import" empty="You haven't imported anything yet." />],
  ],
};

function SampleForm({ busy = false, error = false }: { busy?: boolean; error?: boolean }) {
  const [customer, setCustomer] = useState(busy || error ? "a" : "");
  const [quantity, setQuantity] = useState("10");
  const [date, setDate] = useState("");
  return (
    <Form
      title="New order"
      note="Nothing is saved until you press Save."
      busy={busy}
      problems={customer ? [] : ["choose a customer"]}
      error={error ? { title: "The order wasn't saved", message: 'Your company has no product named "Sella Rice 5kg".' } : null}
      save={{ label: "Save order", busyLabel: "Saving…", onSave: () => {} }}
      summary={<>Estimated total: <strong>Rs 17,900</strong></>}
    >
      <FieldGroup title="Customer and date">
        <div className="row">
          <SelectField label="Customer" value={customer} onChange={setCustomer} placeholder="Choose a customer…" options={[{ value: "a", label: "Khan Brothers General Store · Peshawar" }]} />
          <NumberField label="Quantity" value={quantity} onChange={setQuantity} min={1} max={10_000} />
          <DateField label="Order date" value={date} onChange={setDate} min="2026-10-01" max="2026-12-25" />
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
