// When an order needs a reminder. No database, no clock and no email here: it is
// given the facts and says what to do next, so every case is tested in
// milliseconds (test/reminder-schedule.test.ts).

export const KINDS = ["waiting", "unsent", "late"] as const;
export type Kind = (typeof KINDS)[number];

// Days after the order was raised, approved, or due.
export const SCHEDULE: Record<Kind, readonly number[]> = {
  waiting: [1, 3, 7], // for a manager's approval
  unsent: [2], // approved, and nobody sent it
  late: [1, 3, 7], // sent, and past its expected day
};

const DAY = 86_400_000;
// A look at least this often, even with nothing due. Changes to an order wake the
// run at once; this is for a wake-up call that got lost.
export const LONGEST_WAIT = 7 * DAY;
// An order nobody has finished in a year is forgotten for good.
export const LONGEST_LIFE = 365 * DAY;

export interface OrderFacts {
  kind: Kind | null; // null: received or cancelled, so nothing is waited for
  from: number; // the moment the days are counted from (ms)
  told: number[]; // the days already reminded about, for this same count
  raised: number;
  now: number;
}
export type Next = { do: "stop" } | { do: "remind"; kind: Kind; days: number } | { do: "wait"; ms: number };

export function nextStep({ kind, from, told, raised, now }: OrderFacts): Next {
  if (kind === null || now - raised > LONGEST_LIFE) return { do: "stop" };
  const passed = SCHEDULE[kind].filter((days) => from + days * DAY <= now);
  // Only the latest one. If the run was held up for a week, one email about
  // seven days is enough; the ones for day 1 and day 3 are no use any more.
  const latest = passed.at(-1);
  if (latest !== undefined && !told.includes(latest)) return { do: "remind", kind, days: latest };
  const coming = SCHEDULE[kind].find((days) => from + days * DAY > now);
  const ms = coming === undefined ? LONGEST_WAIT : Math.min(from + coming * DAY - now, LONGEST_WAIT);
  return { do: "wait", ms: Math.max(ms, 1000) }; // the shortest wait Workflows accepts
}
