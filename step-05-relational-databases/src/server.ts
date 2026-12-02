import { McpServer } from "@modelcontextprotocol/server";
import type { Identity } from "./auth/identity";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerWhoAmI } from "./tools/whoami";

export interface ServerOptions {
  // Who is calling: the verified user, the company they chose when they
  // connected (from the token) and their current role (from the database).
  // index.ts builds it before this runs; tools receive it here, never as a
  // tool argument.
  identity: Identity;
}

// The factory that createMcpHandler calls once for every request.
// It builds a brand-new McpServer each time, so no state can leak from one
// request (or one user) to the next. Anything that must outlast a request
// belongs in a store (D1, Neon, a Durable Object), never in memory.
//
// Step 5 replaces the KV notes from steps 2 to 4 with Stockroom's sales data
// in Neon Postgres (src/db/). The sales tools arrive once the schema exists;
// until then the server keeps the two identity tools.
export function createServer({ identity }: ServerOptions): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.5.0",
  });

  // Tools: the model decides when to call them.
  registerWhoAmI(server, identity);
  registerListCompanyMembers(server, identity); // admins only

  return server;
}
