import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler holds no request data:
// it calls createServer() for every request, so each request gets its own
// fresh McpServer. Any path other than /mcp gets a 404.
//
// The factory reads `handler` only when a note changes, long after this line
// has run, so it can refer to the handler it is passed to.
const handler = createMcpHandler(
  () =>
    createServer({
      // Publishes notifications/resources/list_changed to every client that
      // has an open subscriptions/listen stream on THIS handler, in THIS
      // isolate (one running copy of the Worker), and asked for resource list
      // changes. Clients connected to other copies don't hear it; they see the
      // change on their next resources/list. That's fine: the notification is
      // only a hint to re-list early, and KV (not memory) holds the notes.
      onNotesChanged: () => handler.notify.resourcesChanged(),
    }),
  { route: "/mcp" },
);

// Wrap the handler in an object: Wrangler would treat a bare function as the
// default export differently (as a WorkerEntrypoint class).
export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
