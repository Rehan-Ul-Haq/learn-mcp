import { useEffect, useRef, useState } from "react";
import { leftOut, type OrderOutput, orderOutput, type ReorderFormOutput, type ReorderProduct, reorderFormOutput } from "../../src/widgets/contracts";
import { FieldGroup, Form, NumberField, SelectField, TextField } from "../library";
import { OrderCard } from "../order-card/OrderCard";
import { formatMoney, setCurrency } from "../shared/format";
import { parseResult, resultText, type ToolResult } from "../shared/result";
import { mount, Screen } from "../shared/Screen";
import { ErrorBox, Waiting } from "../shared/StateViews";
import { callTool, gotNoAnswer, tellModel, useWidget } from "../shared/useWidget";
import { type Line, problemsWith, startingLines, totalOf } from "./lines";
import "../shared/styles.css";

// The reorder form, shown with open_reorder_form's result.
//
// Choosing another supplier calls open_reorder_form again. Save calls
// create_purchase_order. Both go through the host as the signed-in user, and the
// server prices the order, checks it and decides who has to approve it.

type State = "editing" | "loading" | "saving" | { saved: OrderOutput };

function ReorderForm() {
  const widget = useWidget("Stockroom reorder form");
  const { app, result } = widget;
  const [form, setForm] = useState<ReorderFormOutput | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState("");
  const [state, setState] = useState<State>("editing");
  const sending = useRef(false);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);

  function open(answer: ToolResult) {
    const parsed = parseResult(reorderFormOutput, answer);
    if (!parsed.ok) return setError({ title: "Couldn't open the reorder form", message: parsed.message });
    setCurrency(parsed.data.currency);
    setForm(parsed.data);
    setLines(startingLines(parsed.data));
    setError(null);
  }
  useEffect(() => {
    if (!result) return;
    open(result);
    setState("editing");
  }, [result]);

  if (typeof state === "object") return <OrderCard app={app} order={state.saved} saved />;
  if (!form) return error ? <Screen><ErrorBox title={error.title}>{error.message}</ErrorBox></Screen> : <Waiting widget={widget} />;

  const { products, supplier, suppliers, unmatched } = form;
  const problems = supplier === null ? ["choose a supplier"] : problemsWith(lines, products);
  const total = totalOf(lines, products);
  const busy = state !== "editing";
  const more = leftOut(products, lines);
  const left = products.filter((p) => !lines.some((line) => line.code === p.code));

  async function choose(name: string) {
    if (!app || name === "" || name === supplier) return;
    setState("loading");
    open(await callTool(app, "open_reorder_form", { supplier: name }));
    setState("editing");
  }

  async function save() {
    // Two calls would raise two orders. The button turns off, but only once React
    // has drawn the page again, so a ref, which changes at once, stops a second
    // click that got in before that.
    if (!app || sending.current || state !== "editing" || supplier === null || problems.length > 0) return;
    sending.current = true;
    setState("saving");
    setError(null);
    const answer = await callTool(app, "create_purchase_order", {
      supplier,
      items: lines.map(({ code, quantity }) => ({ product: code, quantity: Number(quantity) })),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    });
    sending.current = false;
    const parsed = parseResult(orderOutput, answer);
    if (parsed.ok) {
      setState({ saved: parsed.data });
      await tellModel(app, answer);
      return;
    }
    // A refusal says so. Anything else may have been saved, and pressing Save
    // again could order everything twice.
    const unsure = !answer.isError || gotNoAnswer(answer);
    setError(
      unsure
        ? { title: "It isn't clear whether the order was saved", message: `${parsed.message}\nAsk “show today's orders” in the chat before you press Save again.` }
        : { title: "The order wasn't saved", message: resultText(answer) },
    );
    setState("editing");
  }

  return (
    <Screen>
      <Form
        level={1}
        title="Reorder"
        note={suppliers.length > 0 ? "It starts with what is running low. Change what you like. Nothing is saved until you press Save." : undefined}
        empty="No supplier has a price list yet, so there is nothing to order. A manager can add prices in the chat."
        busy={busy}
        problems={problems}
        error={error}
        save={{ label: "Save order", busyLabel: state === "saving" ? "Saving…" : "Loading…", onSave: () => void save() }}
        summary={
          supplier !== null && (
            <>
              Total <strong>{formatMoney(total)}</strong> <span className="state">{approvalNote(total, form.approved_at_once_up_to)}</span>
            </>
          )
        }
      >
        {suppliers.length > 0 && (
          <>
            {unmatched.length > 0 && (
              <p className="notice">Not found{supplier ? ` at ${supplier}` : ""}, or more than one fits, so please choose: {unmatched.join(", ")}.</p>
            )}
            <SelectField
              label="Supplier"
              value={supplier ?? ""}
              onChange={(name) => void choose(name)}
              placeholder="Choose a supplier…"
              options={suppliers.map((s) => ({ value: s.name, label: s.to_reorder > 0 ? `${s.name} · ${s.to_reorder} to reorder` : s.name }))}
            />
            {supplier !== null && (
              <>
                <FieldGroup title="Products" note={form.more_products ? `Only the first ${products.length} products are listed. For another one, ask in the chat.` : undefined}>
                  {lines.length === 0 && more.length === 0 && <p className="state">Nothing from this supplier needs reordering now. Add a product to order it anyway.</p>}
                  {lines.map((line) => {
                    const product = products.find((p) => p.code === line.code);
                    return (
                      product && (
                        <LineRow
                          key={line.code}
                          product={product}
                          quantity={line.quantity}
                          onChange={(quantity) => setLines(lines.map((l) => (l === line ? { ...l, quantity } : l)))}
                          onRemove={() => setLines(lines.filter((l) => l !== line))}
                        />
                      )
                    );
                  })}
                  {more.length > 0 && (
                    <p className="notice">
                      {more.length === 1 ? "1 more product" : `${more.length} more products`} from this supplier {more.length === 1 ? "needs" : "need"} reordering:{" "}
                      {more.slice(0, 5).map((p) => p.name).join(", ")}{more.length > 5 ? ` and ${more.length - 5} others` : ""}.{" "}
                      <button type="button" onClick={() => setLines([...lines, ...more.map((p) => ({ code: p.code, quantity: String(p.suggested_quantity) }))])}>
                        {more.length === 1 ? "Add it" : "Add them"}
                      </button>
                    </p>
                  )}
                  {left.length > 0 && (
                    <SelectField
                      label="Add a product"
                      value=""
                      onChange={(code) => {
                        const product = left.find((p) => p.code === code);
                        if (product) setLines([...lines, { code, quantity: String(Math.max(product.suggested_quantity, product.min_order)) }]);
                      }}
                      placeholder="Choose a product…"
                      options={left.map((p) => ({ value: p.code, label: `${p.code} · ${p.name} · ${formatMoney(p.unit_cost)}` }))}
                    />
                  )}
                </FieldGroup>
                <TextField label="Internal notes (the supplier doesn't see them)" value={notes} onChange={setNotes} maxLength={1000} />
              </>
            )}
          </>
        )}
      </Form>
    </Screen>
  );
}

function LineRow({ product, quantity, onChange, onRemove }: { product: ReorderProduct; quantity: string; onChange: (quantity: string) => void; onRemove: () => void }) {
  const { code, name, unit, on_hand, on_order, min_order, unit_cost } = product;
  return (
    <div className="line">
      <span className="what">
        {code} · {name}
        <small>
          On hand: {on_hand} ({unit}). On order: {on_order}. {formatMoney(unit_cost)} each{min_order > 1 ? `, at least ${min_order}` : ""}.
        </small>
      </span>
      <NumberField label="Quantity" value={quantity} onChange={onChange} min={min_order} max={100_000} />
      <span className="amount">{formatMoney(totalOf([{ code, quantity }], [product]))}</span>
      <button type="button" onClick={onRemove} aria-label={`Remove ${code}`}>
        Remove
      </button>
    </div>
  );
}

// Only what to expect: the server decides when the order is saved.
function approvalNote(total: number, upTo: number): string {
  if (upTo <= 0 || total > upTo) return "A manager will have to approve it.";
  return "Small enough to need no approval.";
}

mount(<ReorderForm />);
