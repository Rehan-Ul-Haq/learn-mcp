import type { App } from "@modelcontextprotocol/ext-apps";
import { useRef, useState } from "react";
import { type OrderOutput, orderOutput } from "../../src/widgets/contracts";
import { Table } from "../library";
import { formatDay, setCurrency } from "../shared/format";
import { parseResult } from "../shared/result";
import { Screen } from "../shared/Screen";
import { ErrorBox } from "../shared/StateViews";
import { callTool, tellModel } from "../shared/useWidget";

// One purchase order. The order card shows it, and so does the reorder form once
// the order is saved.
//
// It changes one thing only: "I have sent it", which any member of staff may
// record. Approving and cancelling stay in the chat, where the server asks the
// person to confirm by typing the order's number.

const STATUS: Record<OrderOutput["status"], { words: string; look: string }> = {
  awaiting_approval: { words: "Waiting for approval", look: "badge" },
  approved: { words: "Approved, not sent yet", look: "badge good" },
  sent: { words: "Sent", look: "badge" },
  received: { words: "Received", look: "badge good" },
  cancelled: { words: "Cancelled", look: "badge bad" },
};

export function OrderCard({ app, order: first, saved = false }: { app: App | null; order: OrderOutput; saved?: boolean }) {
  const [order, setOrder] = useState(first);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  setCurrency(order.currency);

  async function call(tool: "get_purchase_order" | "mark_purchase_order_sent") {
    if (!app || busy) return;
    setBusy(true);
    const answer = await callTool(app, tool, { order_no: order.order_no });
    const parsed = parseResult(orderOutput, answer);
    if (parsed.ok) {
      setOrder(parsed.data);
      setError(null);
      await tellModel(app, answer);
    } else {
      setError(parsed.message);
    }
    setBusy(false);
  }

  const { supplier } = order;
  const status = order.late ? { words: "Late", look: "badge bad" } : STATUS[order.status];
  const contact = [supplier.email, supplier.phone, supplier.payment_terms && `terms: ${supplier.payment_terms}`].filter(Boolean).join(" · ");
  return (
    <Screen title={`Order ${order.order_no}`} sub={supplier.name} busy={busy}>
      {saved && (
        <p className="success" role="status">
          Your order is saved.
        </p>
      )}
      <p className="row">
        <span className={status.look}>{status.words}</span>
        {/* The server's text mentions "below" for the text to send, which is where it is. */}
        <span>
          <strong>Next:</strong> {order.next_step}
        </span>
      </p>
      {error && <ErrorBox title="That didn't work">{error}</ErrorBox>}
      <Table
        title="Products"
        busy={busy}
        columns={[
          { key: "code", label: "Code" },
          { key: "name", label: "Product", wrap: true },
          { key: "quantity", label: "Ordered", format: "count" },
          { key: "received", label: "Received", format: "count" },
          { key: "unit", label: "Unit" },
          { key: "unit_cost", label: "Price", format: "money" },
          { key: "line_total", label: "Amount", format: "money" },
        ]}
        rows={order.lines}
        total={{ label: "Total", value: order.total, format: "money" }}
      />
      <History order={order} />
      {contact && <p className="state">Supplier: {contact}</p>}
      {order.notes && (
        <p className="state pre-line">
          <strong>Internal notes:</strong> {order.notes}
        </p>
      )}
      {order.supplier_message && <TextToSend text={order.supplier_message} />}
      {app && (
        <p className="row">
          {order.status === "approved" && (
            <button type="button" className="primary" disabled={busy} onClick={() => void call("mark_purchase_order_sent")}>
              I have sent it
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => void call("get_purchase_order")}>
            Refresh
          </button>
          <span className="state" role="status" aria-live="polite">
            {busy ? "Loading…" : ""}
          </span>
        </p>
      )}
    </Screen>
  );
}

function History({ order }: { order: OrderOutput }) {
  const facts = [
    `Raised by ${order.raised_by} on ${formatDay(order.raised_on)}`,
    order.approval === "within_limit" && "Approved automatically, within the company's limit",
    order.approval === "manager" && `Approved by ${order.approved_by} on ${formatDay(order.approved_on)}${order.own_approval ? ", who also raised it" : ""}`,
    order.sent_on && `Sent by ${order.sent_by} on ${formatDay(order.sent_on)}, delivery expected ${formatDay(order.expected_on)}`,
    ...order.reminders.map((r) => `Reminder on ${formatDay(r.on)}, ${r.about}: ${r.result}`),
    order.received_on && `Received in full on ${formatDay(order.received_on)}`,
    order.cancelled_on && `Cancelled by ${order.cancelled_by} on ${formatDay(order.cancelled_on)}: ${order.cancel_reason}`,
  ].filter((fact) => typeof fact === "string");
  return (
    <ul className="facts" aria-label="What has happened">
      {facts.map((fact) => (
        <li key={fact}>{fact}</li>
      ))}
    </ul>
  );
}

function TextToSend({ text }: { text: string }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);

  // The app may not allow the clipboard. The text is then selected, ready for
  // the keyboard.
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("yes");
    } catch {
      box.current?.select();
      setCopied(document.execCommand("copy") ? "yes" : "no");
    }
  }
  return (
    <section className="panel" aria-labelledby="to-send">
      <h2 id="to-send">Text for the supplier</h2>
      <p className="sub">Stockroom never contacts a supplier. Copy this into an email or WhatsApp yourself.</p>
      <textarea ref={box} readOnly rows={Math.min(text.split("\n").length + 1, 14)} value={text} aria-labelledby="to-send" />
      <p className="row">
        <button type="button" onClick={() => void copy()}>
          Copy the text
        </button>
        <span className="state" role="status" aria-live="polite">
          {copied === "yes" ? "Copied." : copied === "no" ? "Selected. Press Ctrl+C, or Cmd+C on a Mac." : ""}
        </span>
      </p>
    </section>
  );
}
