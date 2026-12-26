import { useEffect, useState } from "react";
import {
  type CreateOrderOutput,
  createOrderOutput,
  type FormProduct,
  type OrderFormOutput,
  orderFormOutput,
} from "../../src/widgets/contracts";
import { DateField, FieldGroup, Form, NumberField, SelectField, Table } from "../library";
import { formatRs } from "../shared/format";
import { mount, Screen } from "../shared/Screen";
import { ErrorBox, Waiting } from "../shared/StateViews";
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
  if (!form) {
    return (
      <Screen>
        <ErrorBox title="Couldn't open the order form">{loadError}</ErrorBox>
      </Screen>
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
  // With no customers or no products there is nothing to choose, so no fields.
  const missingList = form.customers.length === 0 ? "customers" : form.products.length === 0 ? "products" : null;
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

  return (
    <Screen>
      <Form
        level={1}
        title="New order"
        note={missingList ? undefined : "Choose the customer and products, then press Save. Nothing is saved until you do."}
        empty={`Your company has no ${missingList} yet, so there is nothing to order. They come from your sales data.`}
        busy={saving.state === "saving"}
        problems={problems}
        error={saveError ? { title: "The order wasn't saved", message: saveError } : null}
        save={{ label: "Save order", busyLabel: "Saving…", onSave: () => void save() }}
        summary={
          <>
            Estimated total: <strong>{formatRs(estimate)}</strong>{" "}
            <span className="state">(at today's list prices; the server prices the order)</span>
          </>
        }
      >
        {missingList === null && (
          <>
            {unmatched.length > 0 && <p className="notice">Not found in your lists, so please choose: {unmatched.join(", ")}.</p>}

            <FieldGroup
              title="Customer and date"
              note={form.truncated.customers ? `Only the first ${form.customers.length} customers are listed.` : undefined}
            >
              <div className="row">
                <SelectField
                  label="Customer"
                  value={customer}
                  onChange={setCustomer}
                  placeholder="Choose a customer…"
                  options={form.customers.map((c) => ({ value: c.email, label: `${c.name} · ${c.city}` }))}
                />
                <DateField
                  label="Order date (empty for today)"
                  value={orderDate}
                  onChange={setOrderDate}
                  min={daysBefore(today, MAX_DAYS_BACK)}
                  max={today}
                />
              </div>
            </FieldGroup>

            <FieldGroup
              title="Products"
              note={form.truncated.products ? `Only the first ${form.products.length} products are listed.` : undefined}
            >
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
            </FieldGroup>
          </>
        )}
      </Form>
    </Screen>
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
  const quantity = Number(line.quantity);
  return (
    <div className="line">
      <SelectField
        label={`Product ${index + 1}`}
        value={line.product}
        onChange={(product) => onChange({ ...line, product })}
        placeholder="Choose a product…"
        options={products.map((p) => ({ value: p.name, label: `${p.name} · ${formatRs(p.list_price)}` }))}
      />
      <NumberField label="Quantity" value={line.quantity} onChange={(typed) => onChange({ ...line, quantity: typed })} min={1} max={MAX_QUANTITY} />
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
    <Screen>
      <div className="success" role="status">
        <strong>Order {order.order_no} saved.</strong> {order.customer.name} ({order.customer.city}), dated {order.order_date}.
      </div>
      <Table
        title="What was ordered"
        note="Charged at today's list prices"
        columns={[
          { key: "product", label: "Product", wrap: true },
          { key: "quantity", label: "Quantity", format: "count" },
          { key: "unit_price", label: "Unit price", format: "money" },
          { key: "line_total", label: "Amount", format: "money" },
        ]}
        rows={order.lines}
        total={{ label: "Total", value: order.total, format: "money" }}
      />
      <p className="row">
        <button type="button" onClick={onAnother}>
          Enter another order
        </button>
      </p>
    </Screen>
  );
}

mount(<OrderForm />);
