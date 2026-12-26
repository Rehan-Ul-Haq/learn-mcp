// The plan check (step 20): may this company make this call, on its plan, this
// month? src/security/instrument.ts asks it before every tool runs, and
// src/security/methods.ts before the Events methods. A widget's calls take the
// same path as the model's, so they get the same check.
//
//   const taken = await takeUsage(ctx, { tool_calls: 1 });
//   if (!taken.ok) return taken.result;      // over the limit: nothing was counted
//   ...
//   await taken.giveBack();                  // the call did nothing after all
//
// The count and the decision are in the company's CompanyUsage object
// (src/state/company-usage.ts). The plan it checks against is a copy of Neon's,
// which this file reads when the object has none or an old one.

import type { CallToolResult } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { withOutcome } from "../security/outcome";
import { databaseErrorResult } from "../sales/format";
import { TIME_ZONE, todayIn } from "../sales/place-order";
import { type Amounts, type Meter, monthAfter, type PlanCopy, type Usage } from "../state/company-usage";
import { companyUsage } from "../state/company-usage-client";
import type { TenantContext } from "../tenant/context";
import { type CompanyPlan, companyPlan, forBilling, listPlans } from "./store";

type Company = Pick<TenantContext, "orgId">;

// An action using this much of a month's limit asks the person first.
export const LARGE_SHARE = 0.2;

export const METER_LABELS: Record<Meter, string> = {
  tool_calls: "tool calls",
  report_months: "report months",
  import_rows: "imported rows",
};

// Where an admin changes the plan: a page on the web, never a screen in the
// chat. The one place the link is made, so a listing that may not show it
// needs one change, here.
export function plansLink(): string {
  return `${new URL(env.BETTER_AUTH_URL).origin}/plans`;
}

export const usageMonth = () => todayIn(TIME_ZONE).slice(0, 7);
export const resetsOn = (month: string) => `${monthAfter(month)}-01`;

// ---- The plan, from Neon ----------------------------------------------------

export async function loadPlan({ orgId }: Company): Promise<{ company: CompanyPlan; copy: PlanCopy }> {
  return forBilling(orgId, async (db) => {
    const company = await companyPlan(db, orgId);
    const plan = (await listPlans(db)).find((p) => p.id === company.planId);
    // Impossible while company_plans.plan_id references plans.
    if (plan === undefined) throw new Error("The company's plan isn't in the price list");
    return {
      company,
      copy: {
        planId: plan.id,
        name: plan.name,
        rank: plan.rank,
        version: company.version,
        limits: { tool_calls: plan.toolCalls, report_months: plan.reportMonths, import_rows: plan.importRows },
      },
    };
  });
}

// After the webhook changed the plan: the very next call uses the new limits.
export async function refreshPlan(company: Company): Promise<void> {
  const { copy } = await loadPlan(company);
  await companyUsage(company).setPlan(copy);
}

// ---- Taking and giving back --------------------------------------------------

type Read = ({ status: "ok" } & Usage) | ({ status: "over"; meter: Meter } & Usage);

async function take(company: Company, month: string, amounts: Amounts): Promise<Read> {
  const object = companyUsage(company);
  const first = await object.take(month, amounts);
  if (first.status !== "plan_needed") return first;
  const second = await object.take(month, amounts, (await loadPlan(company)).copy);
  if (second.status === "plan_needed") throw new Error("CompanyUsage refused a plan it was just given");
  return second;
}

// This month's plan and usage. Takes nothing.
export async function readUsage(company: Company): Promise<Usage & { month: string }> {
  const month = usageMonth();
  const { plan, used } = await take(company, month, {});
  return { plan, used, month };
}

export type TakenUsage = { ok: true; plan: PlanCopy; giveBack: () => Promise<void> } | { ok: false; result: CallToolResult };

// Takes the amounts, or answers with the result the tool should return.
export async function takeUsage(company: Company, amounts: Amounts): Promise<TakenUsage> {
  const month = usageMonth();
  let taken: Read;
  try {
    taken = await take(company, month, amounts);
  } catch (error) {
    // No plan, no call: Neon is what every tool needs anyway.
    return { ok: false, result: databaseErrorResult(error) };
  }
  if (taken.status === "over") return { ok: false, result: limitResult(taken, taken.meter, amounts[taken.meter] ?? 1, month) };
  // The month is kept, so a call that ends after midnight returns to the month it took from.
  return { ok: true, plan: taken.plan, giveBack: () => companyUsage(company).giveBack(month, amounts) };
}

// ---- What the person is told -------------------------------------------------

const count = (n: number) => n.toLocaleString("en-US");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (month: string) => MONTHS[Number(month.slice(5, 7)) - 1];

// What ran out, when it comes back, and the one link that fixes it now.
export function limitText({ plan, used }: Usage, meter: Meter, amount: number, month: string): string {
  const limit = plan.limits[meter];
  const left = Math.max(0, limit - used[meter]);
  const what = METER_LABELS[meter];
  const happened =
    left === 0
      ? `Your company has used all ${count(limit)} ${what} that its ${plan.name} plan includes for ${monthName(month)}.`
      : `This needs ${count(amount)} ${what}, and your company has ${count(left)} of its ${count(limit)} left for ${monthName(month)} on the ${plan.name} plan.`;
  return (
    `${happened} Nothing was done. The count starts again on ${resetsOn(month)}. A company admin can see or change the plan at ${plansLink()} ` +
    "(it opens in the browser). Tell the user, and don't retry until then."
  );
}

export function limitResult(usage: Usage, meter: Meter, amount: number, month: string): CallToolResult {
  return withOutcome(
    {
      isError: true,
      content: [{ type: "text", text: limitText(usage, meter, amount, month) }],
      structuredContent: {
        error: "plan_limit",
        plan: usage.plan.name,
        limit_of: METER_LABELS[meter],
        limit: usage.plan.limits[meter],
        used: usage.used[meter],
        resets_on: resetsOn(month),
        plans_url: plansLink(),
      },
    },
    "plan_limit",
  );
}

// ---- Before a costly action --------------------------------------------------

export type Cost = { ok: true; large: boolean; text: string } | { ok: false; result: CallToolResult };

// What an action would use, before anyone is asked or anything is taken.
// `text` states the share, for the confirmation.
export async function costOf(company: Company, meter: Meter, amount: number): Promise<Cost> {
  let usage: Usage & { month: string };
  try {
    usage = await readUsage(company);
  } catch (error) {
    return { ok: false, result: databaseErrorResult(error) };
  }
  const limit = usage.plan.limits[meter];
  const left = limit - usage.used[meter];
  if (amount > left) return { ok: false, result: limitResult(usage, meter, amount, usage.month) };
  const share = amount / limit;
  return {
    ok: true,
    large: share >= LARGE_SHARE,
    text:
      `It uses ${count(amount)} of the ${count(limit)} ${METER_LABELS[meter]} your company's ${usage.plan.name} plan includes each month ` +
      `(${Math.max(1, Math.round(share * 100))}%), and leaves ${count(left - amount)} for the rest of ${monthName(usage.month)}.`,
  };
}

// ---- Background work ----------------------------------------------------------

// Work started on a paid plan carries that plan's rank. Right before it acts,
// has the company moved to a lower one? Read from Neon now, never from a copy.
// Null when it may go on. (Nothing is below Free, so Free work needs no look.)
export async function planDropped(orgId: string, startedRank: number): Promise<string | null> {
  if (startedRank === 0) return null;
  const { copy } = await loadPlan({ orgId });
  return copy.rank < startedRank ? `the company's plan changed to ${copy.name} after it was started` : null;
}

