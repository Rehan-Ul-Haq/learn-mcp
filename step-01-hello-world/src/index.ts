import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler holds no request data:
// it calls createServer() for every request, so each request gets its own
// fresh McpServer. It serves only the /mcp route (its default).
const handler = createMcpHandler(createServer, { route: "/mcp" });

// Wrap the handler in an object: Wrangler would treat a bare function as the
// default export differently (as a WorkerEntrypoint class).
export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
