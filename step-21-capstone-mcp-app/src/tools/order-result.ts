// One purchase order as every order tool answers it: the same facts for the
// model, the same shape for the screen, and names instead of user IDs.

import type { CallToolResult } from "@modelcontextprotocol/server";
import { companyName, memberNames, personIn } from "../auth/members";
import { STATUS_WORDS } from "../inventory/orders";
import { money, textTable } from "../results";
import { markUntrusted, oneLine, quoted } from "../security/untrusted";
import type { TenantContext } from "../tenant/context";
import type { OrderOutput, PurchaseOrder } from "../widgets/contracts";

const UNTRUSTED = ["supplier names", "contact details", "payment terms", "product names", "order notes", "cancel reasons", "display names"];

export async function orderResult(ctx: TenantContext, read: PurchaseOrder, headline = ""): Promise<CallToolResult> {
  const names = await memberNames(ctx.orgId, [read.raised_by, read.approved_by, read.sent_by, read.cancelled_by]);
  const person = (id: string | null) => (id === null ? null : personIn(names, id));
  // The IDs decide it, not the names: two people can have the same name.
  const own_approval = read.approval === "manager" && read.approved_by === read.raised_by && !read.raised_by.startsWith("service:");
  const order: OrderOutput = {
    ...read,
    own_approval,
    raised_by: personIn(names, read.raised_by),
    approved_by: person(read.approved_by),
    sent_by: person(read.sent_by),
    cancelled_by: person(read.cancelled_by),
    // Only while there is a reason to send it, so nobody sends an order that
    // still waits for approval or was cancelled.
    supplier_message: read.status === "approved" || read.status === "sent" ? supplierMessage(read, await companyName(ctx.orgId)) : null,
  };

  const { supplier, currency } = order;
  const history = [
    `Raised by ${quoted(order.raised_by)} on ${order.raised_on}.`,
    order.approval === "within_limit" && "Approved automatically: within the company's limit.",
    order.approval === "manager" && `Approved by ${quoted(order.approved_by!)} on ${order.approved_on}${own_approval ? ", who also raised it" : ""}.`,
    order.sent_on && `Sent by ${quoted(order.sent_by!)} on ${order.sent_on}, expected on ${order.expected_on}${order.late ? " (LATE)" : ""}.`,
    order.received_on && `Received in full on ${order.received_on}.`,
    order.cancelled_on && `Cancelled by ${quoted(order.cancelled_by!)} on ${order.cancelled_on}: ${quoted(order.cancel_reason!, 300)}.`,
  ];
  const contact = [supplier.email && `email ${quoted(supplier.email)}`, supplier.phone && `phone ${quoted(supplier.phone)}`, supplier.payment_terms && `terms ${quoted(supplier.payment_terms)}`];
  const text = [
    headline,
    `${order.order_no} to ${quoted(supplier.name)}: ${STATUS_WORDS[order.status]}. Total ${money(currency, order.total)}.`,
    textTable(
      order.lines.map((line) => ({
        code: line.code,
        name: line.name,
        ordered: `${line.quantity} ${line.unit}`,
        received: line.received,
        "unit cost": money(currency, line.unit_cost),
        cost: money(currency, line.line_total),
      })),
    ),
    history.filter(Boolean).join(" "),
    contact.some(Boolean) && `Supplier: ${contact.filter(Boolean).join(", ")}.`,
    order.notes && `Internal notes: ${quoted(order.notes, 1000)}`,
    order.reminders.length > 0 && `Reminders: ${order.reminders.map((r) => `${r.on}, ${r.about}: ${r.result}`).join("; ")}.`,
    `Next: ${order.next_step}`,
    order.status === "approved" && `Text to send to the supplier:\n\n${order.supplier_message}`,
  ];
  return markUntrusted({ content: [{ type: "text", text: text.filter(Boolean).join("\n\n") }], structuredContent: { ...order } }, UNTRUSTED);
}

// What staff paste into an email or WhatsApp. The internal notes stay out of it.
function supplierMessage(order: PurchaseOrder, company: string): string {
  const lines = order.lines.map((line) => {
    const theirs = line.supplier_code ? `your code ${oneLine(line.supplier_code)}, ` : "";
    return `- ${line.quantity} ${oneLine(line.unit)}: ${oneLine(line.name)} (${theirs}our code ${line.code}) at ${money(order.currency, line.unit_cost)} each`;
  });
  return [
    `Purchase order ${order.order_no}${company ? ` from ${oneLine(company)}` : ""}`,
    `To: ${oneLine(order.supplier.name)}`,
    "",
    "Please supply:",
    ...lines,
    "",
    `Total: ${money(order.currency, order.total)}`,
    ...(order.supplier.payment_terms ? [`Payment terms: ${oneLine(order.supplier.payment_terms)}`] : []),
    `Please confirm the delivery date, and put ${order.order_no} on the delivery note.`,
  ].join("\n");
}
