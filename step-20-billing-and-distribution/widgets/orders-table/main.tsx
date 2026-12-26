import { useEffect, useState } from "react";
import { type ListOrdersOutput, listOrdersOutput } from "../../src/widgets/contracts";
import { formatCount, formatPeriod, formatRs } from "../shared/format";
import { type Column, Table } from "../library";
import { mount, Screen } from "../shared/Screen";
import { ErrorBox, Waiting } from "../shared/StateViews";
import { parseResult } from "../shared/result";
import { callTool, tellModel, useWidget } from "../shared/useWidget";
import { type Cursors, pageState } from "./pages";
import "../shared/styles.css";

// The orders table, shown with list_orders' result.
//
// The first page comes from the call the model made. Next and Previous call
// list_orders again, through the host, with the same filters and the cursor
// the tool gave out: the server pages, the widget only keeps the cursors it
// was given (so it can go back). Each page is at most 50 rows, by the tool.
// What the page is called and where the buttons lead is in ./pages.ts.

// Only these arguments are filters; anything else in the model's call is ignored.
const FILTERS = ["from", "to", "customer", "product", "limit"] as const;

const COLUMNS: Column[] = [
  { key: "order_no", label: "Order" },
  { key: "order_date", label: "Date" },
  { key: "customer", label: "Customer", wrap: true },
  { key: "city", label: "City" },
  { key: "lines", label: "Lines", format: "count" },
  { key: "units", label: "Units", format: "count" },
  { key: "total", label: "Total", format: "money" },
];

interface View {
  page: ListOrdersOutput;
  cursors: Cursors;
}

function OrdersTable() {
  const widget = useWidget("Stockroom orders table");
  const { app, input, result } = widget;
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The model's own call: show its page.
  useEffect(() => {
    if (!result) return;
    const parsed = parseResult(listOrdersOutput, result);
    if (parsed.ok) {
      const cursor = typeof input?.cursor === "string" ? input.cursor : undefined;
      setView({ page: parsed.data, cursors: [cursor] });
      setError(null);
    } else {
      setError(parsed.message);
    }
  }, [result, input]);

  const filters: Record<string, unknown> = {};
  for (const key of FILTERS) if (input?.[key] !== undefined) filters[key] = input[key];

  async function goTo(cursors: Cursors) {
    if (!app) return;
    setBusy(true);
    const cursor = cursors.at(-1);
    const answer = await callTool(app, "list_orders", cursor ? { ...filters, cursor } : filters);
    const parsed = parseResult(listOrdersOutput, answer);
    if (parsed.ok) {
      setView({ page: parsed.data, cursors });
      setError(null);
      await tellModel(app, answer);
    } else {
      setError(parsed.message);
    }
    setBusy(false);
  }

  if (!view && !error) return <Waiting widget={widget} />;

  const described = [
    formatPeriod(filters.from, filters.to),
    typeof filters.customer === "string" ? `customer contains “${filters.customer}”` : "",
    typeof filters.product === "string" ? `product contains “${filters.product}”` : "",
  ].filter(Boolean);
  const at = pageState(view?.cursors ?? [undefined], view?.page.next_cursor ?? null);
  const orders = view?.page.orders ?? [];
  const pageTotal = orders.reduce((sum, order) => sum + order.total, 0);

  return (
    <Screen title="Orders" sub={`Newest first · ${described.join(" · ")}`} busy={busy}>
      {error && <ErrorBox title="Couldn't load the orders">{error}</ErrorBox>}

      {view && (
        <>
          <Table
            title={at.label}
            note={orders.length > 0 ? `${formatCount(orders.length)} orders, together ${formatRs(pageTotal)}` : undefined}
            empty={at.first ? "No orders match. Try wider filters." : "No more orders."}
            busy={busy}
            columns={COLUMNS}
            rows={orders}
          />
          <nav className="row spread" aria-label="Pages of orders">
            <span className="state" role="status" aria-live="polite">
              {busy ? "Loading…" : at.status}
            </span>
            <span className="row">
              <button type="button" disabled={busy || !at.back.to} onClick={() => at.back.to && goTo(at.back.to)}>
                {at.back.label}
              </button>
              <button type="button" disabled={busy || !at.next} onClick={() => at.next && goTo(at.next)}>
                Next page
              </button>
            </span>
          </nav>
        </>
      )}
    </Screen>
  );
}

mount(<OrdersTable />);
