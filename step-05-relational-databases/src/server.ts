import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import type { Identity } from "./auth/identity";
import { userNotes } from "./notes/store";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/notes";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListNotes } from "./tools/list-notes";
import { registerWhoAmI } from "./tools/whoami";

export interface ServerOptions {
  // Who is calling: the verified user, the company they chose when they
  // connected (from the token) and their current role (from the database).
  // index.ts builds it before this runs; tools receive it here, never as a
  // tool argument.
  identity: Identity;
  // Called after a note is created or deleted, to tell clients that the
  // note:// resource list changed. index.ts wires it to the handler's notify.
  // It carries no note data: clients that hear it simply re-list, and the
  // re-list shows each caller only their own notes.
  onNotesChanged: () => void;
}

// The factory that createMcpHandler calls once for every request.
// It builds a brand-new McpServer each time, so no state can leak from one
// request (or one user) to the next. Anything that must outlast a request
// belongs in a store (KV, D1, Neon, a Durable Object), never in memory.
export function createServer({ identity, onNotesChanged }: ServerOptions): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.4.0",
  });

  // createMcpHandler doesn't pass env to this factory, so the bindings come
  // from the "cloudflare:workers" module. NOTES is the KV namespace bound in
  // wrangler.jsonc. The tools never see the whole namespace: they get this
  // caller's notes only (keys under org:<orgId>:user:<userId>:note:), built
  // from the verified identity, so no tool can reach another user's notes.
  const notes = userNotes(env.NOTES, identity);

  // Tools: the model decides when to call them.
  registerListNotes(server, notes);
  registerGetNote(server, notes);
  registerCreateNote(server, notes, onNotesChanged);
  registerDeleteNote(server, notes, onNotesChanged);
  registerWhoAmI(server, identity);
  registerListCompanyMembers(server, identity); // admins only

  // Resources: the host app (or the user) decides which notes to attach.
  registerNoteResources(server, notes);

  // Prompts: the user picks them, e.g. from a slash menu.
  registerSummarizeNotes(server);

  return server;
}
