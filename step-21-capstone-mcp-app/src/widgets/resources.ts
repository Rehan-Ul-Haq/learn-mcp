import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { McpUiResourceMeta } from "@modelcontextprotocol/ext-apps";
// Each page, built by `npm run build:widgets` into one self-contained file
// (React, the MCP Apps library, styles and code all inlined). Vite turns it into
// a string when the Worker is built, so it ships inside the Worker and nothing is
// fetched at run time. If a file is missing, run that script.
import dashboardHtml from "../../widgets/dist/dashboard/index.html?raw";
import orderCardHtml from "../../widgets/dist/order-card/index.html?raw";
import reorderFormHtml from "../../widgets/dist/reorder-form/index.html?raw";
import stockTableHtml from "../../widgets/dist/stock-table/index.html?raw";
import { CATALOG, type WidgetKind } from "./catalog";
import { DASHBOARD_URI, ORDER_CARD_URI, REORDER_FORM_URI, STOCK_TABLE_URI } from "./uris";

// The screens this server can show. Each is a fixed screen (book lesson
// 20.10): the model picks which one, by calling the tool that points to it,
// and the tool's result fills it in. The model never writes the page itself.
//
// The pages hold no data: every company gets the same HTML, and a company's
// data reaches a page only in its own tool results. So unlike a tool result,
// a screen can't leak one company's data to another, and needs no tenant check.
//
// To add one:
//   1. widgets/<name>/index.html and main.tsx, built from widgets/library/;
//   2. its name in WIDGETS (scripts/build-widgets.ts);
//   3. its address in uris.ts, and an entry here.
interface Screen {
  uri: string;
  name: string;
  kinds: WidgetKind[]; // the library widgets it is built from
  description: string;
  html: string;
  copies?: boolean; // it has a Copy button
}
const SCREENS: Screen[] = [
  {
    uri: STOCK_TABLE_URI,
    name: "Stock table",
    kinds: ["table"],
    description:
      "The company's products with what is on hand, on order and low, which the user can filter, search and page through. Shown " +
      "with list_stock, for seeing or finding products.",
    html: stockTableHtml,
  },
  {
    uri: REORDER_FORM_URI,
    name: "Reorder form",
    kinds: ["form", "table"],
    description:
      "An order to one supplier, filled in with what needs reordering. Shown with open_reorder_form, for ordering goods. Nothing " +
      "is saved until the user presses Save, which calls create_purchase_order and then shows the saved order.",
    html: reorderFormHtml,
    copies: true,
  },
  {
    uri: ORDER_CARD_URI,
    name: "Purchase order card",
    kinds: ["table"],
    description:
      "One purchase order: its status, lines and total, who raised, approved and sent it, what has arrived, and the text to send to " +
      "the supplier. Shown with get_purchase_order and by every tool that changes one order.",
    html: orderCardHtml,
    copies: true,
  },
  {
    uri: DASHBOARD_URI,
    name: "Inventory dashboard",
    kinds: ["kpi", "chart", "table"],
    description:
      "The parts that answer the user's question on one screen: headline figures, what is low, waiting or late, stock value and the " +
      "most used products. Shown with show_inventory_dashboard, for an overview or a question with several sides.",
    html: dashboardHtml,
  },
];

const builtFrom = (kinds: WidgetKind[]) => `Built from: ${kinds.map((kind) => CATALOG[kind].name).join(", ")}.`;

// An explicit, empty content security policy (MCP Apps spec,
// McpUiResourceCsp in @modelcontextprotocol/ext-apps). Every list is empty, so
// the host gives each page its strictest sandbox: no fetch or WebSocket to
// anywhere (connect-src), no script, style, image or font from outside
// (resource domains), no nested frames, and no base URI but the page's own.
// So even if a page ever rendered someone's injected HTML (it doesn't: React
// shows every value as text), that HTML couldn't send data anywhere.
// The pages don't need more: everything they show comes in tool results, and
// they reach the server only through the host (app.callServerTool). The spec
// treats an omitted csp the same way; declaring it empty records the decision
// where a reviewer can see it.
//
// The two pages with a Copy button also ask to write to the clipboard. An app
// may say no; the page then selects the text instead.
const uiMeta = ({ copies = false }: Screen): { ui: McpUiResourceMeta } => ({
  ui: {
    prefersBorder: true,
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
    ...(copies ? { permissions: { clipboardWrite: {} } } : {}),
  },
});

export function registerWidgetResources(server: McpServer): void {
  for (const screen of SCREENS) {
    const meta = uiMeta(screen);
    registerAppResource(
      server,
      screen.name,
      screen.uri,
      { description: `${screen.description} ${builtFrom(screen.kinds)}`, mimeType: RESOURCE_MIME_TYPE, _meta: meta },
      async () => ({
        contents: [{ uri: screen.uri, mimeType: RESOURCE_MIME_TYPE, text: screen.html, _meta: meta }],
      }),
    );
  }
}
