import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { type ListOrdersOutput, listOrdersOutput } from "../../src/widgets/contracts";
import { formatCount, formatPeriod, formatRs } from "../shared/format";
import { Empty, ErrorBox, Waiting } from "../shared/StateViews";
import { parseResult } from "../shared/result";
import { callTool, useWidget } from "../shared/useWidget";
import "../shared/styles.css";

// The orders table, shown with list_orders' result.
//
// The first page comes from the call the model made. Next and Previous call
// list_orders again, through the host, with the same filters and the cursor
// the tool gave out: the server pages, the widget only keeps the cursors it
// was given (so it can go back). Each page is at most 50 rows, by the tool.

// Only these arguments are filters; anything else in the model's call is ignored.
const FILTERS = ["from", "to", "customer", "product", "limit"] as const;

interface View {
  page: ListOrdersOutput;
  // The cursor each page shown so far was asked for with (undefined: the first page).
  cursors: (string | undefined)[];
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

  async function goTo(cursors: (string | undefined)[]) {
    if (!app) return;
    setBusy(true);
    const cursor = cursors.at(-1);
    const answer = await callTool(app, "list_orders", cursor ? { ...filters, cursor } : filters);
    const parsed = parseResult(listOrdersOutput, answer);
    if (parsed.ok) {
      setView({ page: parsed.data, cursors });
      setError(null);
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
  const pageNumber = view ? view.cursors.length : 1;
  const orders = view?.page.orders ?? [];
  const pageTotal = orders.reduce((sum, order) => sum + order.total, 0);

  return (
    <main className="widget" aria-busy={busy}>
      <h1>Orders</h1>
      <p className="sub">Newest first · {described.join(" · ")}</p>

      {error && <ErrorBox title="Couldn't load the orders">{error}</ErrorBox>}

      {view && orders.length === 0 && (
        <Empty>{pageNumber > 1 ? "No more orders." : "No orders match. Try wider filters."}</Empty>
      )}

      {orders.length > 0 && (
        <div className="table-wrap">
          <table>
            <caption>
              Page {pageNumber}: {formatCount(orders.length)} orders, together {formatRs(pageTotal)}
            </caption>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Date</th>
                <th scope="col">Customer</th>
                <th scope="col">City</th>
                <th scope="col" className="num">Lines</th>
                <th scope="col" className="num">Units</th>
                <th scope="col" className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.order_no}>
                  {/* Text from the database is rendered as text: React escapes it, so a
                      customer name holding page code can't run (practice question 7). */}
                  <th scope="row">{order.order_no}</th>
                  <td>{order.order_date}</td>
                  <td className="wrap">{order.customer}</td>
                  <td>{order.city}</td>
                  <td className="num">{formatCount(order.lines)}</td>
                  <td className="num">{formatCount(order.units)}</td>
                  <td className="num">{formatRs(order.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {view && (
        <nav className="row spread" aria-label="Pages of orders" style={{ marginTop: 10 }}>
          <span className="state" role="status" aria-live="polite">
            {busy ? "Loading…" : view.page.next_cursor ? "More orders match." : "That's all of them."}
          </span>
          <span className="row">
            <button type="button" disabled={busy || view.cursors.length < 2} onClick={() => goTo(view.cursors.slice(0, -1))}>
              Previous page
            </button>
            <button
              type="button"
              disabled={busy || !view.page.next_cursor}
              onClick={() => goTo([...view.cursors, view.page.next_cursor ?? undefined])}
            >
              Next page
            </button>
          </span>
        </nav>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
