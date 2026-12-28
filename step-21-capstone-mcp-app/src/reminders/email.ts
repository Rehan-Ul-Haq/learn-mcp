// What a reminder says, and sending it with Cloudflare Email Service.
//
// It holds the order's number and a count of days, and nothing anybody typed: no
// supplier, product, note or company name, so nobody can use our email to carry
// their own message. And no link, so a fake one with a link stands out. The
// manager opens the app they already use and asks for the order.

import { withSpan } from "../observability/spans";
import { errorForLog } from "../security/log";
import type { Kind } from "./schedule";

// A server without a sending domain has neither binding (reminderFrom: null in
// cloudflare.config.ts): email is off, and reminders show in the app only.
export interface Mail {
  binding: SendEmail;
  from: string;
}
export function mailOf({ EMAIL, REMINDER_FROM }: { EMAIL?: SendEmail; REMINDER_FROM?: string }): Mail | null {
  return EMAIL && REMINDER_FROM ? { binding: EMAIL, from: REMINDER_FROM } : null;
}

export interface Reminder {
  orderNo: string;
  kind: Kind;
  days: number;
}

const SAYS: Record<Kind, (days: string) => { short: string; long: string; do: string }> = {
  waiting: (days) => ({ short: "is waiting for approval", long: `has been waiting for a manager's approval for ${days}`, do: "approve or cancel it" }),
  unsent: (days) => ({ short: "was approved but not sent", long: `was approved ${days} ago, but nobody has recorded sending it to the supplier`, do: "send it, then mark it as sent" }),
  late: (days) => ({ short: "is late", long: `is ${days} past its expected delivery day, and not everything has arrived`, do: "ask the supplier for a new date, or book the delivery in" }),
};

export function writeReminder({ orderNo, kind, days }: Reminder): { subject: string; text: string } {
  const says = SAYS[kind](days === 1 ? "1 day" : `${days} days`);
  return {
    subject: `Purchase order ${orderNo} ${says.short}`,
    text: [
      `Purchase order ${orderNo} ${says.long}.`,
      `To ${says.do}, open Stockroom Inventory in Claude or ChatGPT and say: "Show me order ${orderNo}".`,
      "You get this email because you are a manager in Stockroom Inventory. We never put links in these emails.",
    ].join("\n\n"),
  };
}

// Trying again can't help with these: the address, the sender or the message
// itself is refused. Anything else (busy, over today's quota, not ready, or an
// error nobody has seen before) is thrown, and the Workflow tries again.
const FINAL = new Set([
  "E_VALIDATION_ERROR",
  "E_FIELD_MISSING",
  "E_SENDER_NOT_VERIFIED",
  "E_SENDER_DOMAIN_NOT_AVAILABLE",
  "E_SENDER_DOMAIN_NOT_CONFIGURED",
  "E_RECIPIENT_NOT_ALLOWED",
  "E_RECIPIENT_PLAN_RESTRICTED", // on the free plan: an address I haven't verified
  "E_RECIPIENT_SUPPRESSED",
  "E_ACCOUNT_SUSPENDED",
]);

export async function sendReminder(mail: Mail, to: string, reminder: Reminder): Promise<"sent" | "failed"> {
  try {
    // No address in the span, only what kind of reminder it was.
    await withSpan("email.send", { "stockroom.reminder": reminder.kind }, () =>
      mail.binding.send({ from: { email: mail.from, name: "Stockroom Inventory" }, to, ...writeReminder(reminder) }),
    );
    return "sent";
  } catch (error) {
    // The code only: the message can quote the address.
    const { code } = errorForLog(error);
    if (code === undefined || !FINAL.has(code)) throw new Error(`The email service didn't take the reminder (${code ?? "no code"}).`);
    console.error({ event: "reminder.email_refused", code });
    return "failed";
  }
}
