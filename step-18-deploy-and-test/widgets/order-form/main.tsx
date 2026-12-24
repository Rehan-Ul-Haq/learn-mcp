import { StrictMode, useEffect, useId, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  type CreateOrderOutput,
  createOrderOutput,
  type FormProduct,
  type OrderFormOutput,
  orderFormOutput,
} from "../../src/widgets/contracts";
import { formatRs } from "../shared/format";
import { Empty, ErrorBox, Waiting } from "../shared/StateViews";
import { parseResult, resultText } from "../shared/result";
import { callTool, useWidget } from "../shared/useWidget";
import "../shared/styles.css";

// The order form, shown with open_order_form's result: the company's
// customers and products to choose from, and whatever the user already said.
//
// Save calls create_order through the host, as the signed-in user. The server
// prices the order and checks the company, the customer, every product and
// the date again: the form only makes it easy to ask. Its own checks below are
// for the user's convenience, never for security.

// The same limits as create_order (src/sales/create-order.ts).
const MAX_LINES = 25;
const MAX_QUANTITY = 10_000;
const MAX_DAYS_BACK = 90;

interface Line {
  key: number; // React's handle on the row, so removing one keeps the others' inputs
  product: string; // a product name from the list, or "" for not chosen yet
  quantity: string; // as typed; checked before saving
}

type Saving = { state: "editing" } | { state: "saving" } | { state: "saved"; order: CreateOrderOutput };

let nextKey = 1;
const newLine = (product = "", quantity = "1"): Line => ({ key: nextKey++, product, quantity });

// "Today" in Pakistan time, as create_order dates orders, as YYYY-MM-DD.
function todayInKarachi(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
}
function daysBefore(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function OrderForm() {
  const widget = useWidget("Stockroom order form");
  const { app, result } = widget;
  const [form, setForm] = useState<OrderFormOutput | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [customer, setCustomer] = useState(""); // the chosen customer's email
  const [orderDate, setOrderDate] = useState(""); // "" means today
  const [lines, setLines] = useState<Line[]>([newLine()]);
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [saving, setSaving] = useState<Saving>({ state: "editing" });
  const [saveError, setSaveError] = useState<string | null>(null);

  // The result arrives: fill the lists, and start from what the user said,
  // matching names without caring about capitals. Anything that doesn't
  // match is listed, so the user can pick the right one.
  useEffect(() => {
    if (!result) return;
    const parsed = parseResult(orderFormOutput, result);
    if (!parsed.ok) {
      setLoadError(parsed.message);
      return;
    }
    const data = parsed.data;
    setForm(data);
    setLoadError(null);
    const missing: string[] = [];
    const wanted = data.prefill.customer;
    if (wanted) {
      const match = data.customers.find((c) => same(c.email, wanted) || same(c.name, wanted));
      if (match) setCustomer(match.email);
      else missing.push(`customer “${wanted}”`);
    }
    const prefilled = data.prefill.items.flatMap((item) => {
      const match = data.products.find((p) => same(p.name, item.product));
      if (!match) missing.push(`product “${item.product}”`);
      return match ? [newLine(match.name, String(item.quantity))] : [];
    });
    if (prefilled.length > 0) setLines(prefilled.slice(0, MAX_LINES));
    setUnmatched(missing);
  }, [result]);

  if (!form && !loadError) return <Waiting widget={widget} />;
  if (!form) return <ErrorBox title="Couldn't open the order form">{loadError}</ErrorBox>;
  if (form.customers.length === 0 || form.products.length === 0) {
    return (
      <main className="widget">
        <h1>New order</h1>
        <Empty>
          Your company has no {form.customers.length === 0 ? "customers" : "products"} yet, so there is nothing to order.
          They come from your sales data.
        </Empty>
      </main>
    );
  }

  if (saving.state === "saved") {
    return (
      <Saved
        order={saving.order}
        onAnother={() => {
          setCustomer("");
          setOrderDate("");
          setLines([newLine()]);
          setUnmatched([]);
          setSaving({ state: "editing" });
        }}
      />
    );
  }

  const productByName = new Map(form.products.map((p) => [p.name, p]));
  const problems = checkLines(customer, lines);
  const estimate = lines.reduce((sum, line) => {
    const product = productByName.get(line.product);
    const quantity = Number(line.quantity);
    return product && Number.isInteger(quantity) ? sum + product.list_price * quantity : sum;
  }, 0);
  const today = todayInKarachi();

  async function save() {
    // create_order isn't idempotent: two clicks would make two orders. The
    // button is disabled while saving, and this check covers a double submit.
    if (!app || saving.state !== "editing" || problems.length > 0) return;
    setSaving({ state: "saving" });
    setSaveError(null);
    const answer = await callTool(app, "create_order", {
      customer,
      ...(orderDate ? { order_date: orderDate } : {}),
      items: lines.map((line) => ({ product: line.product, quantity: Number(line.quantity) })),
    });
    const parsed = parseResult(createOrderOutput, answer);
    if (!parsed.ok) {
      // create_order explains what to fix ("... Nothing was saved."), so show its words.
      setSaveError(answer.isError ? resultText(answer) : parsed.message);
      setSaving({ state: "editing" });
      return;
    }
    setSaving({ state: "saved", order: parsed.data });
    // Tell the model, quietly, so the conversation can go on from the new
    // order. A host that doesn't support this just ignores it.
    const order = parsed.data;
    await app
      .updateModelContext({
        content: [
          {
            type: "text",
            text:
              `The user saved order ${order.order_no} in the order form: ${order.customer.name} (${order.customer.city}), ` +
              `dated ${order.order_date}, ${order.lines.length} ${order.lines.length === 1 ? "line" : "lines"}, total Rs ${order.total}.`,
          },
        ],
      })
      .catch(() => undefined);
  }

  const busy = saving.state === "saving";
  return (
    <main className="widget">
      <h1>New order</h1>
      <p className="sub">Choose the customer and products, then press Save. Nothing is saved until you do.</p>

      {unmatched.length > 0 && (
        <p className="notice">
          Not found in your lists, so please choose: {unmatched.join(", ")}.
        </p>
      )}

      {/* A <form> for its grouping and labels only. Save is a plain button, not a
          submit: a host's sandbox may leave out "allow-forms", and then the browser
          drops a form submission without a sound (the preview host caught this). */}
      <form onSubmit={(event) => event.preventDefault()} aria-busy={busy} noValidate>
        <fieldset disabled={busy}>
          <legend>Customer and date</legend>
          <div className="row">
            <label style={{ flex: "2 1 240px" }}>
              Customer
              <select value={customer} onChange={(e) => setCustomer(e.target.value)} required>
                <option value="">Choose a customer…</option>
                {form.customers.map((c) => (
                  <option key={c.email} value={c.email}>
                    {c.name} · {c.city}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ flex: "1 1 150px" }}>
              Order date (empty for today)
              <input
                type="date"
                value={orderDate}
                min={daysBefore(today, MAX_DAYS_BACK)}
                max={today}
                onChange={(e) => setOrderDate(e.target.value)}
              />
            </label>
          </div>
          {form.truncated.customers && <p className="state">Only the first {form.customers.length} customers are listed.</p>}
        </fieldset>

        <fieldset disabled={busy}>
          <legend>Products</legend>
          {lines.map((line, index) => (
            <LineRow
              key={line.key}
              index={index}
              line={line}
              products={form.products}
              price={productByName.get(line.product)?.list_price}
              canRemove={lines.length > 1}
              onChange={(changed) => setLines(lines.map((l) => (l.key === line.key ? changed : l)))}
              onRemove={() => setLines(lines.filter((l) => l.key !== line.key))}
            />
          ))}
          <button type="button" disabled={lines.length >= MAX_LINES} onClick={() => setLines([...lines, newLine()])}>
            Add a product
          </button>
          {form.truncated.products && <p className="state">Only the first {form.products.length} products are listed.</p>}
        </fieldset>

        <div className="row spread">
          <span>
            Estimated total: <strong>{formatRs(estimate)}</strong>{" "}
            <span className="state">(at today's list prices; the server prices the order)</span>
          </span>
          <button type="button" className="primary" disabled={busy || problems.length > 0} onClick={() => void save()}>
            {busy ? "Saving…" : "Save order"}
          </button>
        </div>
        {problems.length > 0 && (
          <p className="state" id="form-problems">
            To save: {problems.join("; ")}.
          </p>
        )}
        {saveError && <ErrorBox title="The order wasn't saved">{saveError}</ErrorBox>}
      </form>
    </main>
  );
}

function LineRow(props: {
  index: number;
  line: Line;
  products: FormProduct[];
  price: number | undefined;
  canRemove: boolean;
  onChange: (line: Line) => void;
  onRemove: () => void;
}) {
  const { index, line, products, price, canRemove, onChange, onRemove } = props;
  const id = useId();
  const quantity = Number(line.quantity);
  return (
    <div className="line">
      <label htmlFor={`${id}-product`}>
        Product {index + 1}
        <select id={`${id}-product`} value={line.product} onChange={(e) => onChange({ ...line, product: e.target.value })}>
          <option value="">Choose a product…</option>
          {products.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name} · {formatRs(p.list_price)}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor={`${id}-quantity`}>
        Quantity
        <input
          id={`${id}-quantity`}
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_QUANTITY}
          step={1}
          value={line.quantity}
          onChange={(e) => onChange({ ...line, quantity: e.target.value })}
        />
      </label>
      <span className="amount" aria-label={`Line ${index + 1} amount`}>
        {price !== undefined && Number.isInteger(quantity) && quantity > 0 ? formatRs(price * quantity) : "–"}
      </span>
      <button type="button" onClick={onRemove} disabled={!canRemove} aria-label={`Remove product ${index + 1}`}>
        Remove
      </button>
    </div>
  );
}

// What still stops the form from being saved, in words.
function checkLines(customer: string, lines: Line[]): string[] {
  const problems: string[] = [];
  if (!customer) problems.push("choose a customer");
  if (lines.some((line) => !line.product)) problems.push("choose a product on every line");
  if (
    lines.some((line) => {
      const quantity = Number(line.quantity);
      return !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY;
    })
  ) {
    problems.push(`give each line a whole quantity from 1 to ${MAX_QUANTITY.toLocaleString("en-PK")}`);
  }
  const chosen = lines.map((line) => line.product).filter(Boolean);
  if (new Set(chosen).size < chosen.length) problems.push("list each product once (add the quantities together)");
  return problems;
}

function Saved({ order, onAnother }: { order: CreateOrderOutput; onAnother: () => void }) {
  return (
    <main className="widget">
      <div className="success" role="status">
        <strong>Order {order.order_no} saved.</strong> {order.customer.name} ({order.customer.city}), dated{" "}
        {order.order_date}.
      </div>
      <div className="table-wrap">
        <table>
          <caption>Charged at today's list prices</caption>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="num">Quantity</th>
              <th scope="col" className="num">Unit price</th>
              <th scope="col" className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((line) => (
              <tr key={line.product}>
                <th scope="row">{line.product}</th>
                <td className="num">{line.quantity}</td>
                <td className="num">{formatRs(line.unit_price)}</td>
                <td className="num">{formatRs(line.line_total)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={3}>
                Total
              </th>
              <td className="num">
                <strong>{formatRs(order.total)}</strong>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="row" style={{ marginTop: 10 }}>
        <button type="button" onClick={onAnother}>
          Enter another order
        </button>
      </p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
