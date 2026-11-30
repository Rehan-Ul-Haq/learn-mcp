import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";

// The factory that createMcpHandler calls once for every request.
// It builds a brand-new McpServer each time, so no state can leak from one
// request (or one user) to the next. Anything that must outlast a request
// belongs in a store (KV, D1, Neon, a Durable Object), never in memory.
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.2.0",
  });

  // createMcpHandler doesn't pass env to this factory, so the bindings come
  // from the "cloudflare:workers" module. NOTES is the KV namespace bound in
  // wrangler.jsonc; the tools get it as an argument, which keeps them easy
  // to test and easy to scope per user later (step 4).
  const notes = env.NOTES;
  registerListNotes(server, notes);
  registerGetNote(server, notes);
  registerCreateNote(server, notes);
  registerDeleteNote(server, notes);

  return server;
}
