import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { appToolScope, needs } from "../auth/scopes";
import { buildDashboard, needsPeriod } from "../dashboard/build";
import { customPeriod, type DashboardPeriod, namedPeriod } from "../dashboard/period";
import { dashboardText, outsiderFieldsOf } from "../dashboard/text";
import { EARLIEST_MONTH } from "../reports/period";
import { databaseErrorResult } from "../sales/format";
import { TIME_ZONE, todayIn } from "../sales/place-order";
import { markUntrusted } from "../security/untrusted";
import type { TenantContext } from "../tenant/context";
import { MAX_FORECAST_MONTHS } from "../dashboard/months";
import { type DashboardPart, dashboardOutput, dashboardPart, MAX_PARTS, PERIOD_NAMES, type PeriodName } from "../widgets/contracts";
import { DASHBOARD_URI } from "../widgets/uris";

// Step 19: one screen for one question. The model chooses the parts from an
// approved list and names a period; the server checks the choice, works out the
// dates and fills in every figure (src/dashboard/). The model can't send a
// title, a number or any page code: there is no field for one.
//
// It only reads. The widget's own period menu calls this same tool through the
// host, as the signed-in user, so a click is checked exactly like the model's call.

const isoDate = z.iso.date();

const TITLES: Record<PeriodName, string> = {
  this_month: "This month", last_month: "Last month", next_month: "Next month",
  this_quarter: "This quarter", last_quarter: "Last quarter", next_quarter: "Next quarter",
  this_year: "This year", last_year: "Last year", custom: "Sales",
};

const nameOf = (part: DashboardPart) => (part.type === "kpi" ? "kpi" : `${part.type} ${part.show}`);

export function registerShowDashboard(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "show_dashboard",
    {
      ...appToolScope(needs.read),
      title: "Sales dashboard",
      description:
        `Show one screen that answers the user's question about their company's sales, made of 1 to ${MAX_PARTS} parts that you ` +
        "choose. The server fills in every figure, in Pakistani rupees (Rs). Use this for an open question or an overview (\"how did " +
        "we do last quarter?\", \"how is business?\"), for a question with more than one side (\"our top customers, and who has gone " +
        "quiet\"), for a sales forecast, and for what only this tool can draw: slow products, customers who stopped ordering, " +
        "one-time and repeat customers, sales by category or city, and price changes. Use it for those even when the user wants " +
        "advice or a count rather than a list: they can check the answer against the screen. Choose only parts that answer the question, " +
        "the most important first. Good choices: overview = kpi, chart trend, chart product; forecast = chart forecast, kpi; what to " +
        "stop stocking = table slow_products, chart category; where sales come from = chart city, chart category; customers = chart " +
        "customer, table lapsed_customers; monthly review = kpi, chart trend, chart product, chart customer, then list_orders for the " +
        "month's large orders. When the user asks about two or more of their latest import, latest sales report and draft order, " +
        "use this once (report import, report sales_report, table draft) instead of calling a tool for each; for just one of them " +
        "use get_import_status, get_report_status or view_draft. Call it once, not once for each part. Use " +
        "get_sales_summary instead when the user asks only for revenue month by month, best sellers or top customers, or for one " +
        "total; answer_business_question for the average order value; list_orders to find or page through orders; " +
        "generate_sales_report when they want a report built; open_order_form to enter an order.",
      inputSchema: z.strictObject({
        period: z
          .enum(PERIOD_NAMES)
          .optional()
          .describe(
            "The period the sales parts cover, in calendar months, quarters and years; the server works out the dates. Use custom, " +
              "with from and to, for any other period, such as a named month. Use a next_ period only for a forecast. Leave it out " +
              "when no part shows sales (only draft, import or sales_report).",
          ),
        from: isoDate.optional().describe("For custom only: the first day, YYYY-MM-DD."),
        to: isoDate.optional().describe("For custom only: the last day, YYYY-MM-DD."),
        parts: z
          .array(dashboardPart)
          .min(1)
          .max(MAX_PARTS)
          .refine((parts) => new Set(parts.map(nameOf)).size === parts.length, "Each part can be on the screen only once.")
          .describe("What the screen shows, from top to bottom."),
      }),
      outputSchema: dashboardOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: DASHBOARD_URI } },
    },
    async ({ period: name, from, to, parts }) => {
      const today = todayIn(TIME_ZONE);
      const chosen = choosePeriod({ name, from, to, parts, today });
      if ("problem" in chosen) return { isError: true, content: [{ type: "text", text: chosen.problem }] };
      const { period } = chosen;
      try {
        const views = await buildDashboard(ctx, parts, period, today);
        const dashboard = {
          title: period ? TITLES[period.name] : "Your work in progress",
          period: period && { name: period.name, from: period.from, to: period.to },
          parts: views,
        };
        return markUntrusted({ content: [{ type: "text", text: dashboardText(dashboard) }], structuredContent: dashboard }, outsiderFieldsOf(views));
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}

interface Asked {
  name?: PeriodName;
  from?: string;
  to?: string;
  parts: DashboardPart[];
  today: string;
}

// The period, or what to fix, in words the model can act on.
function choosePeriod({ name, from, to, parts, today }: Asked): { period: DashboardPeriod | null } | { problem: string } {
  const sales = parts.filter(needsPeriod);
  if (sales.length === 0) return { period: null };
  if (!name) return { problem: `Say which period: ${sales.map(nameOf).join(", ")} ${sales.length === 1 ? "shows" : "show"} sales. Use one of ${PERIOD_NAMES.join(", ")}.` };
  if (name !== "custom" && (from || to)) return { problem: `${name} has its own dates. Leave out from and to, or use the period custom.` };
  let period: DashboardPeriod;
  if (name === "custom") {
    if (!from || !to) return { problem: "A custom period needs both from and to." };
    if (from > to) return { problem: `The date range is backwards: from (${from}) is after to (${to}).` };
    if (from.slice(0, 7) < EARLIEST_MONTH) return { problem: `Sales start from ${EARLIEST_MONTH} at the earliest; ${from} is too early.` };
    period = customPeriod(from, to);
  } else {
    period = namedPeriod(name, today);
  }
  const months = (Number(period.to.slice(0, 4)) - Number(period.from.slice(0, 4))) * 12 + Number(period.to.slice(5, 7)) - Number(period.from.slice(5, 7)) + 1;
  if (months > MAX_FORECAST_MONTHS && parts.some((part) => part.type === "chart" && part.show === "forecast")) {
    return { problem: `A forecast covers at most ${MAX_FORECAST_MONTHS} months; this period is ${months}.` };
  }
  return { period };
}
