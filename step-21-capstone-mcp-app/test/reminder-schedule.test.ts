// When a reminder is due, what it says, and what happens when the email service
// says no. No database, no clock and no real email.

import { describe, expect, it } from "vitest";
import { mailOf, sendReminder, writeReminder } from "../src/reminders/email";
import { type Kind, KINDS, LONGEST_LIFE, LONGEST_WAIT, nextStep, SCHEDULE } from "../src/reminders/schedule";

const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1);
const at = (days: number, told: number[] = [], kind: Kind | null = "waiting") => nextStep({ kind, from: START, told, raised: START, now: START + days * DAY });

describe("nextStep", () => {
  it("reminds after 1, 3 and 7 days, once each, and sleeps in between", () => {
    expect(at(0)).toEqual({ do: "wait", ms: DAY });
    expect(at(1)).toEqual({ do: "remind", kind: "waiting", days: 1 });
    expect(at(1, [1])).toEqual({ do: "wait", ms: 2 * DAY });
    expect(at(3, [1])).toEqual({ do: "remind", kind: "waiting", days: 3 });
    expect(at(3, [1, 3])).toEqual({ do: "wait", ms: 4 * DAY });
    expect(at(7, [1, 3])).toEqual({ do: "remind", kind: "waiting", days: 7 });
    expect(at(8, [1, 3, 7])).toEqual({ do: "wait", ms: LONGEST_WAIT }); // three are enough; still watching
  });

  it("sends one reminder, not three, when it was held up for a week", () => {
    expect(at(9)).toEqual({ do: "remind", kind: "waiting", days: 7 });
    expect(at(9, [7])).toEqual({ do: "wait", ms: LONGEST_WAIT }); // and never goes back to day 1
  });

  it("reminds once about an order nobody sent", () => {
    expect(SCHEDULE.unsent).toEqual([2]);
    expect(at(1, [], "unsent")).toEqual({ do: "wait", ms: DAY });
    expect(at(2, [], "unsent")).toEqual({ do: "remind", kind: "unsent", days: 2 });
  });

  it("waits for a delivery that is due in the future, but looks at least weekly", () => {
    expect(at(-3, [], "late")).toEqual({ do: "wait", ms: 4 * DAY });
    expect(at(-30, [], "late")).toEqual({ do: "wait", ms: LONGEST_WAIT });
  });

  it("stops when the order is finished, or a year old", () => {
    expect(at(1, [], null)).toEqual({ do: "stop" });
    expect(at(LONGEST_LIFE / DAY + 1)).toEqual({ do: "stop" });
  });

  it("never waits for less than a second, which Workflows refuses", () => {
    expect(nextStep({ kind: "waiting", from: START, told: [], raised: START, now: START + DAY - 5 })).toEqual({ do: "wait", ms: 1000 });
  });
});

describe("what a reminder says", () => {
  it("names the order and the days, and holds no link", () => {
    for (const kind of KINDS) {
      const { subject, text } = writeReminder({ orderNo: "PO-261227-7KQ2M", kind, days: 3 });
      expect(subject).toContain("PO-261227-7KQ2M");
      expect(text).toContain("3 days");
      expect(subject + text).not.toMatch(/https?:|www\.|<|\bundefined\b/);
      expect(subject).not.toMatch(/[\r\n]/);
    }
    expect(writeReminder({ orderNo: "PO-261227-7KQ2M", kind: "late", days: 1 }).text).toContain("is 1 day past");
  });
});

describe("sending it", () => {
  it("is off without an address to send from, or without the right to send", () => {
    const EMAIL = service().mail.binding;
    expect(mailOf({})).toBeNull();
    expect(mailOf({ EMAIL })).toBeNull();
    expect(mailOf({ REMINDER_FROM: "reminders@stockroom.example" })).toBeNull();
    expect(mailOf({ EMAIL, REMINDER_FROM: "reminders@stockroom.example" })).not.toBeNull();
  });

  const reminder = { orderNo: "PO-261227-7KQ2M", kind: "waiting" as const, days: 1 };
  const service = (code?: string) => {
    const sent: { to: string; from: { email: string } }[] = [];
    const binding = {
      send: async (message: (typeof sent)[number]) => {
        if (code !== undefined) throw Object.assign(new Error("refused someone@example.com"), { code });
        sent.push(message);
        return { messageId: "m1" };
      },
    } as unknown as SendEmail;
    return { sent, mail: { binding, from: "reminders@stockroom.example" } };
  };

  it("writes to one person, from our own address", async () => {
    const { sent, mail } = service();
    expect(await sendReminder(mail, "sana@example.com", reminder)).toBe("sent");
    expect(sent).toMatchObject([{ to: "sana@example.com", from: { email: "reminders@stockroom.example" } }]);
  });

  it.each(["E_RECIPIENT_PLAN_RESTRICTED", "E_RECIPIENT_SUPPRESSED", "E_SENDER_NOT_VERIFIED"])("gives up on %s, which trying again can't fix", async (code) => {
    expect(await sendReminder(service(code).mail, "sana@example.com", reminder)).toBe("failed");
  });

  it.each(["E_RATE_LIMIT_EXCEEDED", "E_DAILY_LIMIT_EXCEEDED", "E_INTERNAL_SERVER_ERROR", "E_SOMETHING_NEW"])("throws on %s, so the step tries again, without quoting the address", async (code) => {
    const error = await sendReminder(service(code).mail, "sana@example.com", reminder).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(code);
    expect((error as Error).message).not.toContain("someone@example.com");
  });
});
