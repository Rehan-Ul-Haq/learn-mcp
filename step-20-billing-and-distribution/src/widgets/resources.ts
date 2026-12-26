import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { McpUiResourceMeta } from "@modelcontextprotocol/ext-apps";
// Each widget, built by `npm run build:widgets` into one self-contained HTML
// file (React, the MCP Apps library, styles and code all inlined). Vite turns
// the file into a string when the Worker is built, so it ships inside the
// Worker: no asset server, no store, nothing fetched at run time. If a file
// is missing, the build stops here: run `npm run build:widgets`.
import dashboardHtml from "../../widgets/dist/dashboard/index.html?raw";
import orderFormHtml from "../../widgets/dist/order-form/index.html?raw";
import ordersTableHtml from "../../widgets/dist/orders-table/index.html?raw";
import planHtml from "../../widgets/dist/plan/index.html?raw";
import salesChartHtml from "../../widgets/dist/sales-chart/index.html?raw";
import taskStatusHtml from "../../widgets/dist/task-status/index.html?raw";
import { CATALOG, type WidgetKind } from "./catalog";
import { DASHBOARD_URI, ORDER_FORM_URI, ORDERS_TABLE_URI, PLAN_URI, SALES_CHART_URI, TASK_STATUS_URI } from "./uris";

// The screens this server can show. Each is a fixed screen (book lesson
// 20.10): the model picks which one, by calling the tool that points to it,
// and the tool's result fills it in. The model never writes the page itself.
//
// The pages hold no data: every company gets the same HTML, and a company's
// data reaches a page only in its own tool results. So unlike a tool result,
// a widget can't leak one company's data to another, and needs no tenant check.
//
// Step 19: each screen is built from the widget library (widgets/library/).
// `kinds` names the ones it uses, and its description says so in the same words
// as the catalogue (catalog.ts).
const SCREENS: { uri: string; name: string; kinds: WidgetKind[]; description: string; html: string }[] = [
  {
    uri: ORDERS_TABLE_URI,
    name: "Orders table",
    kinds: ["table"],
    description:
      "A table of the company's orders, newest first, with Previous and Next buttons. Shown with list_orders, for " +
      "seeing or finding individual orders.",
    html: ordersTableHtml,
  },
  {
    uri: SALES_CHART_URI,
    name: "Sales chart",
    kinds: ["kpi", "chart"],
    description:
      "The period's sales totals and a bar chart of revenue by month, product or customer, which the user can " +
      "regroup. Shown with get_sales_summary, for how sales are going.",
    html: salesChartHtml,
  },
  {
    uri: ORDER_FORM_URI,
    name: "Order form",
    kinds: ["form", "table"],
    description:
      "A form to enter a new order from the company's own customers and products, with an estimated total. Shown " +
      "with open_order_form; nothing is saved until the user presses Save, which calls create_order.",
    html: orderFormHtml,
  },
  {
    // Step 14.
    uri: TASK_STATUS_URI,
    name: "Sales report status",
    kinds: ["report"],
    description:
      "A sales report's progress while it is built (the step it is on, pages of orders read), then the finished " +
      "report: totals, best month, revenue by month and the top products and customers. Shown with " +
      "generate_sales_report; it follows the report with get_report_status.",
    html: taskStatusHtml,
  },
  {
    // Step 19. Still a screen of approved parts: the model picks which of them
    // to show, by name, and never writes the page (book lesson 20.10).
    uri: DASHBOARD_URI,
    name: "Dashboard",
    kinds: ["kpi", "chart", "table", "report"],
    description:
      "One screen made of the parts that answer the user's question: headline figures, charts, tables and reports, " +
      "for a period the user can change. Shown with show_dashboard.",
    html: dashboardHtml,
  },
  {
    // Step 20. It shows and links; paying happens on the web, never here.
    uri: PLAN_URI,
    name: "Plan and usage",
    kinds: ["kpi"],
    description:
      "The company's plan and how much of this month's limits it has used, with a button that opens the plans page in " +
      "the browser. Shown with get_my_plan.",
    html: planHtml,
  },
];

const builtFrom = (kinds: WidgetKind[]) => `Built from: ${kinds.map((kind) => CATALOG[kind].name).join(", ")}.`;

// Step 16: an explicit, empty content security policy (MCP Apps spec,
// McpUiResourceCsp in @modelcontextprotocol/ext-apps). Every list is empty, so
// the host gives each page its strictest sandbox: no fetch or WebSocket to
// anywhere (connect-src), no script, style, image or font from outside
// (resource domains), no nested frames, and no base URI but the page's own.
// So even if a page ever rendered someone's injected HTML (it doesn't: React
// shows every value as text), that HTML couldn't send data anywhere.
// The pages don't need more: everything they show comes in tool results, and
// they reach the server only through the host (app.callServerTool). The spec
// treats an omitted csp the same way; declaring it empty records the decision
// where a reviewer, and test/widgets.test.ts, can see it.
const UI_META: { ui: McpUiResourceMeta } = {
  ui: {
    prefersBorder: true,
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
  },
};

export function registerWidgetResources(server: McpServer): void {
  for (const screen of SCREENS) {
    registerAppResource(
      server,
      screen.name,
      screen.uri,
      { description: `${screen.description} ${builtFrom(screen.kinds)}`, mimeType: RESOURCE_MIME_TYPE, _meta: UI_META },
      async () => ({
        contents: [{ uri: screen.uri, mimeType: RESOURCE_MIME_TYPE, text: screen.html, _meta: UI_META }],
      }),
    );
  }
}
