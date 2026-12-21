import { McpServer } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant/context";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerCompanySettings } from "./tools/company-settings";
import { registerAddPolicyDocument } from "./tools/add-policy-document";
import { registerCreateOrder } from "./tools/create-order";
import { registerFindProducts } from "./tools/find-products";
import { registerSearchSalesPolicy } from "./tools/search-sales-policy";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListMyCompanies } from "./tools/list-my-companies";
import { registerListOrders } from "./tools/list-orders";
import { registerManageMembers } from "./tools/manage-members";
import { registerWhoAmI } from "./tools/whoami";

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
    name: "learn-mcp-step-08",
    version: "0.8.0",
  });

  // Tools: the model decides when to call them.
  registerWhoAmI(server, ctx);
  registerListMyCompanies(server, ctx);
  registerListCompanyMembers(server, ctx); // admins only
  registerManageMembers(server, ctx); // invite and remove: admins only
  registerCompanySettings(server, ctx); // everyone reads, admins change
  // Sales data, for every member of the company.
  registerDescribeSchema(server, ctx);
  registerAnswerBusinessQuestion(server, ctx);
  registerCompareDesigns(server, ctx);
  // Step 6: paging through orders, and totals by month, product or customer.
  registerListOrders(server, ctx);
  registerGetSalesSummary(server, ctx);
  // Step 6's first write tool: a new order and its lines, in one transaction.
  registerCreateOrder(server, ctx);
  // Step 8: search by meaning, over the company's policies and product
  // descriptions. Both cite what they found, or abstain.
  registerSearchSalesPolicy(server, ctx);
  registerFindProducts(server, ctx);
  // Admins add or replace a policy document; it is embedded through the
  // AI binding and searchable at once.
  registerAddPolicyDocument(server, ctx);

  return server;
}
