import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { appToolScope, needs } from "../auth/scopes";
import { forTenant } from "../db/tenant";
import { dashboardPart } from "../inventory/dashboard";
import { dayIn } from "../inventory/shared";
import { databaseErrorResult, money, textTable } from "../results";
import { markUntrusted } from "../security/untrusted";
import type { TenantContext } from "../tenant/context";
import { settingsIn } from "../tenant/settings";
import { DASHBOARD_PARTS, type DashboardOutput, type DashboardView, dashboardOutput, MAX_DAYS, MIN_DAYS } from "../widgets/contracts";
import { DASHBOARD_URI } from "../widgets/uris";

export function registerInventoryDashboard(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "show_inventory_dashboard",
    {
      ...appToolScope(needs.read),
      title: "Inventory dashboard",
      description:
        "Show one screen with headline figures, charts and short lists about the company's stock and orders, made of the parts you " +
        "choose. Use it for an open question or an overview ('how is the stockroom doing?', 'anything I should worry about?'), for " +
        "stock value, for what is used or sold most, and for questions with more than one side ('what is low, and what is late?'). " +
        "Choose only the parts that answer the question, the most important first, and call this once. Good choices: overview of " +
        "everything = overview, running_low, late_deliveries; what needs me today, for a manager = waiting_approval, " +
        "late_deliveries, running_low; money tied up in stock = stock_value; what moves fastest = most_used. The lists hold " +
        "10 rows. For just one full list, use list_stock (what is low, or finding a product) or list_purchase_orders (what is " +
        "waiting or late). To order something, use open_reorder_form.",
      inputSchema: z.strictObject({
        parts: z
          .array(z.enum(DASHBOARD_PARTS))
          .min(1)
          .max(DASHBOARD_PARTS.length)
          .refine((parts) => new Set(parts).size === parts.length, "Each part can be on the screen only once.")
          .describe(
            "What the screen shows, from top to bottom. overview: stock value, how many products are low or out, and how many orders " +
              "wait or are late. running_low: the most urgent products, with how many to order. stock_value: a chart of what the stock " +
              "is worth by category. waiting_approval: orders waiting for a manager, longest first. late_deliveries: orders past their " +
              "expected day. most_used: a chart of the products sold or used most.",
          ),
        days: z.number().int().min(MIN_DAYS).max(MAX_DAYS).default(30).describe(`For most_used only: how many days back, ${MIN_DAYS} to ${MAX_DAYS}. Default 30.`),
      }),
      outputSchema: dashboardOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: DASHBOARD_URI } },
    },
    async ({ parts, days }): Promise<CallToolResult> => {
      try {
        const dashboard = await forTenant(ctx, async (db) => {
          const { currency, time_zone } = await settingsIn(db, ctx.orgId);
          const today = dayIn(time_zone);
          const views: DashboardView[] = [];
          for (const part of parts) views.push(await dashboardPart(db, ctx.orgId, part, { days, today, currency }));
          return { as_of: today, days, currency, parts: views } satisfies DashboardOutput;
        });
        return markUntrusted({ content: [{ type: "text", text: dashboardText(dashboard) }], structuredContent: dashboard }, writtenByPeople(dashboard.parts));
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}

// The same titles, figures and notes in words: what the model reads, and all
// that an app without screens shows.
export function dashboardText({ as_of, currency, parts }: DashboardOutput): string {
  type Value = string | number | null;
  const write = (value: Value, format: string) =>
    value === null ? "none" : format === "money" && typeof value === "number" ? money(currency, value) : format === "percent" ? `${value}%` : value;
  const body = (view: DashboardView): string => {
    switch (view.type) {
      case "kpi":
        return view.figures.map((f) => `- ${f.label}: ${write(f.value, f.format)}${f.detail ? ` (${f.detail})` : ""}`).join("\n");
      case "chart":
        return view.points.length === 0
          ? ""
          : textTable(view.points.map((p) => ({ [view.labels.point]: p.label, [view.labels.value]: write(p.value, view.format), ...(p.share === undefined ? {} : { share: `${p.share}%` }) })));
      case "table":
        return view.rows.length === 0 ? "" : textTable(view.rows.map((row) => Object.fromEntries(view.columns.map((c) => [c.label, write(row[c.key] ?? null, c.format)]))));
    }
  };
  return [`As of ${as_of}:`, ...parts.map((view) => [`## ${view.title}`, view.note, body(view) || view.empty].filter(Boolean).join("\n\n"))].join("\n\n");
}

// Which parts carry text that people wrote.
function writtenByPeople(parts: DashboardView[]): string[] {
  const fields = new Set<string>();
  for (const view of parts) {
    const rows = view.type === "chart" ? view.points.length : view.type === "table" ? view.rows.length : 0;
    if (rows === 0) continue;
    if (view.part === "running_low" || view.part === "most_used") fields.add("product names");
    if (view.part === "stock_value") fields.add("categories");
    if (view.part === "waiting_approval" || view.part === "late_deliveries") fields.add("supplier names");
  }
  return [...fields];
}
