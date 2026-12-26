import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { version } from "../package.json";
import type { TenantContext } from "./tenant/context";
import { registerBulkImportOrders } from "./tools/bulk-import-orders";
import { registerGetImportStatus } from "./tools/get-import-status";
import { registerApproveReport } from "./tools/approve-report";
import { registerGetReportStatus } from "./tools/get-report-status";
import { registerGenerateSalesReport } from "./tools/generate-sales-report";
import { attachEvents } from "./events/extension";
import { registerListRecentEvents } from "./tools/list-recent-events";
import { attachTasks } from "./tasks/extension";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompanySettings } from "./tools/company-settings";
import { registerAddPolicyDocument } from "./tools/add-policy-document";
import { registerCreateOrder } from "./tools/create-order";
import { registerDraftOrder } from "./tools/draft-order";
import { registerFindProducts } from "./tools/find-products";
import { registerSearchSalesPolicy } from "./tools/search-sales-policy";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListMyCompanies } from "./tools/list-my-companies";
import { registerListOrders } from "./tools/list-orders";
import { registerManageMembers } from "./tools/manage-members";
import { registerOpenOrderForm } from "./tools/open-order-form";
import { registerShowDashboard } from "./tools/show-dashboard";
import { registerGetMyPlan } from "./tools/get-my-plan";
import { registerUpgradePlan } from "./tools/upgrade-plan";
import { registerWhoAmI } from "./tools/whoami";
import { registerUpdateCompanyPlaybook } from "./tools/update-company-playbook";
import { registerWidgetResources } from "./widgets/resources";
import { createSkills } from "./skills/source";
import { instrumentTools } from "./security/instrument";
import { registerListAuditLog } from "./tools/list-audit-log";

export interface ServerOptions {
  // Who is calling, and for which company (src/tenant/context.ts). index.ts
  // resolves it once, before this runs. Every tool receives it here, never as
  // a tool argument, and so must any resource or prompt added later.
  ctx: TenantContext;
}

// The factory that createMcpHandler calls once for every request.
// It builds a brand-new McpServer each time, so no state can leak from one
// request (or one user) to the next. Anything that must outlast a request
// belongs in a store (D1, Neon, a Durable Object), never in memory.
//
// Step 5 replaced the KV notes from steps 2 to 4 with Stockroom's sales data
// in Neon Postgres (src/db/, src/sales/). Step 6 adds list_orders and
// get_sales_summary (read-only) and create_order (writes one order). All of
// them run only fixed SQL, scoped to the caller's company.
export function createServer({ ctx }: ServerOptions): McpServer {
  const server = new McpServer({
    // Step 18: staging and production give different names, so an AI app shows
    // which one it is connected to.
    name: env.WORKER_NAME,
    // Read from package.json, so it can't go stale: it said 0.14.0 until step 17.
    version,
  });

  // Step 16: every tool registered below is rate-limited and audited, and
  // step 20: counted against the company's plan
  // (src/security/instrument.ts). It must come before the first tool.
  instrumentTools(server, ctx);

  // Tools: the model decides when to call them.
  registerWhoAmI(server, ctx);
  registerListMyCompanies(server, ctx);
  registerListCompanyMembers(server, ctx); // admins only
  registerManageMembers(server, ctx); // invite and remove: admins only
  registerListAuditLog(server, ctx); // step 16: who did what, admins only
  registerCompanySettings(server, ctx); // everyone reads, admins change
  // Step 20: the company's plan. Everyone sees it; admins change it, on the web.
  registerGetMyPlan(server, ctx);
  registerUpgradePlan(server, ctx);
  // Sales data, for every member of the company.
  registerDescribeSchema(server, ctx);
  registerAnswerBusinessQuestion(server, ctx);
  // Step 6: paging through orders, and totals by month, product or customer.
  registerListOrders(server, ctx);
  registerGetSalesSummary(server, ctx);
  // Step 19: one screen for one question, from parts the model chooses.
  registerShowDashboard(server, ctx);
  // Step 6's first write tool: a new order and its lines, in one transaction.
  registerCreateOrder(server, ctx);
  // Step 8: search by meaning, over the company's policies and product
  // descriptions. Both cite what they found, or abstain.
  registerSearchSalesPolicy(server, ctx);
  registerFindProducts(server, ctx);
  // Admins add or replace a policy document; it is embedded through the
  // AI binding and searchable at once.
  registerAddPolicyDocument(server, ctx);
  // Step 9: screens. list_orders shows the orders table and get_sales_summary
  // the sales chart (both linked above, in their own files), and
  // open_order_form shows the order form, which saves through create_order.
  registerOpenOrderForm(server, ctx);
  // The widgets themselves: the ui:// resources, the same HTML for every
  // company. They hold no data; data reaches them only in tool results.
  registerWidgetResources(server);

  // Step 11: a draft order built over several messages, kept in the user's
  // UserState Durable Object; submit_draft saves it like create_order.
  registerDraftOrder(server, ctx);

  // Step 12: bulk imports in the background. bulk_import_orders (admins only)
  // queues a CSV's orders and answers at once; the Worker's queue consumer
  // (src/imports/consumer.ts) saves them; get_import_status reports progress.
  registerBulkImportOrders(server, ctx);
  registerGetImportStatus(server, ctx);

  // Step 13: sales reports, built by a Cloudflare Workflow
  // (src/reports/workflow.ts). generate_sales_report (below) starts a run and
  // answers at once; get_report_status follows it; approve_report (admins
  // only) sends the approval the run waits for before it publishes.
  registerGetReportStatus(server, ctx);
  registerApproveReport(server, ctx);

  // Step 14: the same reports as MCP tasks. generate_sales_report answers a
  // client that supports the Tasks extension with a task handle (the report's
  // Workflow run ID); attachTasks answers tasks/get, tasks/update and
  // tasks/cancel on it, and declares the extension. A client without Tasks
  // gets the report's ID instead, for get_report_status. Step 17 removed
  // start_sales_report (one calendar year), which built the same report: the
  // evals showed the model choosing it, so users never saw the report widget.
  registerGenerateSalesReport(server, ctx);
  attachTasks(server, ctx);

  // Step 15: the Events extension (src/events/extension.ts): events/list,
  // events/poll, events/subscribe and events/unsubscribe for order.created
  // and sales.threshold_reached, and the capability in server/discover.
  attachEvents(server, ctx);
  // The same events as a plain tool, for clients without the extension.
  registerListRecentEvents(server, ctx);

  // Step 10: skills. Admins set the company's playbook here; every member
  // gets it as the company-playbook skill.
  registerUpdateCompanyPlaybook(server, ctx);
  // The shared monthly-sales-review skill and this company's playbook,
  // through the Skills over MCP extension (src/skills/source.ts). Attached
  // before the handler connects the server, as the SDK requires.
  createSkills(ctx).attach(server);

  return server;
}
