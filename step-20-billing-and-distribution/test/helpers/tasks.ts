// Raw JSON-RPC requests to /mcp, for the Tasks extension (step 14).
//
// The SDK's Client rejects a tools/call answered with resultType "task" (a
// client follows tasks with @modelcontextprotocol/ext-tasks), so the task
// tests speak JSON-RPC over HTTP themselves. That also shows exactly what goes
// over the wire, headers included: Mcp-Method, and Mcp-Name carrying the tool
// name or the task ID, as the spec's HTTP binding asks.

import { exports } from "cloudflare:workers";
import { BASE, RESOURCE } from "./oauth";

export const TASKS = "io.modelcontextprotocol/tasks";
const PROTOCOL = "2026-07-28";

export type RpcError = { code: number; message: string };
// `challenge` is the WWW-Authenticate header of a 401 or 403 (step 16).
export type Rpc = { result?: Record<string, unknown>; error?: RpcError; status: number; challenge?: string };

let nextId = 1;

// One request, the way a 2026-07-28 client sends it: the envelope in
// params._meta (protocol version, client info and capabilities, which declare
// the Tasks extension only when `tasks` is true), and the standard headers.
// Step 15: the Events methods carry Mcp-Name too (params.name); `mcpName`
// overrides it, to test a mismatch.
export async function rpc(
  token: string,
  method: string,
  params: Record<string, unknown>,
  { tasks = true, mcpName, elicitation = false, links = false }: { tasks?: boolean; mcpName?: string; elicitation?: boolean; links?: boolean } = {},
): Promise<Rpc> {
  const nameHeader =
    mcpName ??
    (method === "tools/call" || (method.startsWith("events/") && method !== "events/list")
      ? String(params.name)
      : method.startsWith("tasks/")
        ? String(params.taskId)
        : undefined);
  const body = {
    jsonrpc: "2.0",
    id: nextId++,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": PROTOCOL,
        "io.modelcontextprotocol/clientInfo": { name: "task-test-client", version: "1.0.0" },
        // Step 16: `elicitation` declares form-mode elicitation, so destructive
        // tools ask through a form instead of the two-call fallback.
        "io.modelcontextprotocol/clientCapabilities": {
          ...(tasks ? { extensions: { [TASKS]: {} } } : {}),
          // Step 20: `links` declares URL-mode elicitation as well.
          ...(elicitation || links ? { elicitation: { ...(elicitation ? { form: {} } : {}), ...(links ? { url: {} } : {}) } } : {}),
        },
      },
    },
  };
  const response = await exports.default.fetch(
    new Request(RESOURCE, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        // Real HTTP requests always carry Host, and the MCP handler checks it.
        host: new URL(BASE).host,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL,
        "mcp-method": method,
        ...(nameHeader === undefined ? {} : { "mcp-name": nameHeader }),
      },
      body: JSON.stringify(body),
    }),
  );
  const text = await response.text();
  // The answer comes as JSON, or as one server-sent event.
  const json = text.trimStart().startsWith("{")
    ? text
    : text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5))
        .join("");
  const challenge = response.headers.get("www-authenticate") ?? undefined;
  if (!json) return { status: response.status, challenge };
  const message = JSON.parse(json) as { result?: Record<string, unknown>; error?: RpcError };
  return { ...message, status: response.status, challenge };
}
