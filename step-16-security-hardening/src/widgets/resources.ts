import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { McpUiResourceMeta } from "@modelcontextprotocol/ext-apps";
// Each widget, built by `npm run build:widgets` into one self-contained HTML
// file (React, the MCP Apps library, styles and code all inlined). Vite turns
// the file into a string when the Worker is built, so it ships inside the
// Worker: no asset server, no store, nothing fetched at run time. If a file
// is missing, the build stops here: run `npm run build:widgets`.
import orderFormHtml from "../../widgets/dist/order-form/index.html?raw";
import ordersTableHtml from "../../widgets/dist/orders-table/index.html?raw";
import salesChartHtml from "../../widgets/dist/sales-chart/index.html?raw";
import taskStatusHtml from "../../widgets/dist/task-status/index.html?raw";
import { ORDER_FORM_URI, ORDERS_TABLE_URI, SALES_CHART_URI, TASK_STATUS_URI } from "./uris";

// The screens this server can show. Each is a fixed screen (book lesson
// 20.10): the model picks which one, by calling the tool that points to it,
// and the tool's result fills it in. The model never writes the page itself.
//
// The pages hold no data: every company gets the same HTML, and a company's
// data reaches a page only in its own tool results. So unlike a tool result,
// a widget can't leak one company's data to another, and needs no tenant check.
const WIDGETS = [
  {
    uri: ORDERS_TABLE_URI,
    name: "Orders table",
    description:
      "A table of the company's orders, newest first, with Previous and Next buttons. Shown with list_orders, for " +
      "seeing or finding individual orders.",
    html: ordersTableHtml,
  },
  {
    uri: SALES_CHART_URI,
    name: "Sales chart",
    description:
      "The period's sales totals and a bar chart of revenue by month, product or customer, which the user can " +
      "regroup. Shown with get_sales_summary, for how sales are going.",
    html: salesChartHtml,
  },
  {
    uri: ORDER_FORM_URI,
    name: "Order form",
    description:
      "A form to enter a new order from the company's own customers and products, with an estimated total. Shown " +
      "with open_order_form; nothing is saved until the user presses Save, which calls create_order.",
    html: orderFormHtml,
  },
  {
    // Step 14.
    uri: TASK_STATUS_URI,
    name: "Sales report status",
    description:
      "A sales report's progress while it is built (the step it is on, pages of orders read), then the finished " +
      "report: totals, best month, revenue by month and the top products and customers. Shown with " +
      "generate_sales_report; it follows the report with get_report_status.",
    html: taskStatusHtml,
  },
] as const;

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
  for (const widget of WIDGETS) {
    registerAppResource(
      server,
      widget.name,
      widget.uri,
      { description: widget.description, mimeType: RESOURCE_MIME_TYPE, _meta: UI_META },
      async () => ({
        contents: [{ uri: widget.uri, mimeType: RESOURCE_MIME_TYPE, text: widget.html, _meta: UI_META }],
      }),
    );
  }
}
