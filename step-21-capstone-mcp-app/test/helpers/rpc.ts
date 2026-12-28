// Raw JSON-RPC requests to /mcp, the way a 2026-07-28 client sends them.
//
// The SDK's Client hides the HTTP answer. These tests look at it: the status,
// the WWW-Authenticate header, and an input_required result as it is sent.

import { exports } from "cloudflare:workers";
import { BASE, RESOURCE } from "./oauth";

const PROTOCOL = "2026-07-28";

export type RpcError = { code: number; message: string };
// `challenge` is the WWW-Authenticate header of a 401 or 403.
export type Rpc = { result?: Record<string, unknown>; error?: RpcError; status: number; challenge?: string };

let nextId = 1;

// `elicitation` declares form-mode elicitation, so a tool that needs a
// confirmation asks through a form instead of the two-call fallback.
export async function rpc(token: string, method: string, params: Record<string, unknown>, { elicitation = false }: { elicitation?: boolean } = {}): Promise<Rpc> {
  const nameHeader = method === "tools/call" ? String(params.name) : undefined;
  const body = {
    jsonrpc: "2.0",
    id: nextId++,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": PROTOCOL,
        "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": elicitation ? { elicitation: { form: {} } } : {},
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
