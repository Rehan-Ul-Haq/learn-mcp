import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { version } from "../package.json";
import { instrumentTools } from "./security/instrument";
import { createSkills } from "./skills/source";
import type { TenantContext } from "./tenant/context";
import { registerCompanySettings } from "./tools/company-settings";
import { registerInventoryDashboard } from "./tools/inventory-dashboard";
import { registerImportList } from "./tools/import-list";
import { registerListAuditLog } from "./tools/list-audit-log";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerManageMembers } from "./tools/manage-members";
import { registerOpenReorderForm } from "./tools/open-reorder-form";
import { registerProducts } from "./tools/products";
import { registerPurchaseOrders } from "./tools/purchase-orders";
import { registerReorderReview } from "./tools/reorder-review";
import { registerStock } from "./tools/stock";
import { registerSuppliers } from "./tools/suppliers";
import { registerWhoAmI } from "./tools/whoami";
import { registerWidgetResources } from "./widgets/resources";

export interface ServerOptions {
  // Who is calling, and for which company (src/tenant/context.ts). index.ts
  // resolves it once, before this runs. Every tool receives it here, never as
  // a tool argument, and so must any resource added later.
  ctx: TenantContext;
}

// The factory that createMcpHandler calls once for every request.
// It builds a brand-new McpServer each time, so no state can leak from one
// request (or one user) to the next. Anything that must outlast a request
// belongs in a store (D1 for sign-in, Neon for everything else), never in memory.
export function createServer({ ctx }: ServerOptions): McpServer {
  const server = new McpServer({
    // Staging and production give different names, so an AI app shows which one
    // it is connected to.
    name: env.WORKER_NAME,
    // Read from package.json, so it can't go stale.
    version,
  });

  // Every tool registered below is rate-limited, audited and logged
  // (src/security/instrument.ts). It must come before the first tool.
  instrumentTools(server, ctx);

  // Who and where
  registerWhoAmI(server, ctx);
  registerCompanySettings(server, ctx); // everyone reads, managers change

  // The stockroom. Managers only: correct_stock, save_*, import_list, and
  // approving or cancelling an order.
  registerInventoryDashboard(server, ctx);
  registerStock(server, ctx);
  registerOpenReorderForm(server, ctx);
  registerReorderReview(server, ctx);
  registerProducts(server, ctx);
  registerSuppliers(server, ctx);
  registerPurchaseOrders(server, ctx);
  registerImportList(server, ctx);

  // Running the company: managers only
  registerListCompanyMembers(server, ctx);
  registerManageMembers(server, ctx);
  registerListAuditLog(server, ctx);

  // The screens (ui:// resources), the same HTML for every company. They hold
  // no data: that reaches them only in tool results.
  registerWidgetResources(server);

  // The weekly review and this company's own rules, for apps that can load
  // skills. The others get the same from get_reorder_review.
  createSkills(ctx).attach(server);

  return server;
}
