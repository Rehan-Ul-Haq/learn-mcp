import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { appToolScope, needs } from "../auth/scopes";
import { loadPlan, METER_LABELS, plansLink, readUsage, refreshPlan, resetsOn } from "../billing/gate";
import { isPaid, PRICE_LIST } from "../billing/plans";
import { databaseErrorResult } from "../sales/format";
import type { Meter } from "../state/company-usage";
import type { TenantContext } from "../tenant/context";
import { type PlanOutput, planOutput } from "../widgets/contracts";
import { PLAN_URI } from "../widgets/uris";

// Step 20: the company's plan and what it has used this month. Free of the
// plan's own limits (ALWAYS_AVAILABLE, src/security/instrument.ts), so a company
// that has run out can still see why.
//
// The plan is read from Neon now, not from the usage object's copy: an admin who
// has just paid looks here first.
export function registerGetMyPlan(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "get_my_plan",
    {
      ...appToolScope(needs.read),
      title: "See our plan and usage",
      description:
        "Show the user's company's Stockroom plan (Free, Pro or Team) and how much of this month's limits it has used: tool " +
        "calls, report months and imported rows, shared by everyone in the company. Use this when the user asks which plan " +
        "they are on, what is left this month, when it resets, or whether an upgrade has gone through. It changes nothing; " +
        "to move to a better plan use upgrade_plan. This is about paying for Stockroom, not about the company's own sales.",
      inputSchema: z.strictObject({}),
      outputSchema: planOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: PLAN_URI } },
    },
    async () => {
      try {
        const { company } = await loadPlan(ctx);
        let usage = await readUsage(ctx);
        // The object's copy is behind: bring it up to date rather than show old limits.
        if (usage.plan.version !== company.version) {
          await refreshPlan(ctx);
          usage = await readUsage(ctx);
        }
        const until = company.currentPeriodEnd?.toISOString().slice(0, 10) ?? "the end of the paid month";
        const notice =
          company.status === "past_due"
            ? "The last payment failed. An admin should update the card on the plans page to keep the plan."
            : isPaid(company.status) && company.cancelAtPeriodEnd
              ? `The plan was cancelled. It stays until ${until}, then the company moves to Free.`
              : null;
        const result: PlanOutput = {
          plan: usage.plan.name,
          price_usd: (PRICE_LIST.find((p) => p.id === usage.plan.planId)?.priceCents ?? 0) / 100,
          month: usage.month,
          resets_on: resetsOn(usage.month),
          usage: (Object.keys(METER_LABELS) as Meter[]).map((meter) => ({
            what: METER_LABELS[meter],
            used: usage.used[meter],
            limit: usage.plan.limits[meter],
            left: Math.max(0, usage.plan.limits[meter] - usage.used[meter]),
          })),
          notice,
          can_change: ctx.role === "admin",
          plans_url: plansLink(),
        };
        const lines = result.usage.map((u) => `${u.used} of ${u.limit} ${u.what} (${u.left} left)`);
        return {
          content: [
            {
              type: "text",
              text:
                `Plan: ${result.plan}, $${result.price_usd} a month. Used in ${result.month}: ${lines.join("; ")}. ` +
                `The counts start again on ${result.resets_on}. ${notice ? `${notice} ` : ""}` +
                (result.can_change ? `The user can change the plan at ${result.plans_url}.` : "Only a company admin can change the plan."),
            },
          ],
          structuredContent: result,
        };
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}
