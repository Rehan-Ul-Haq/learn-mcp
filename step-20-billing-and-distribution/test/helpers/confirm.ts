// Step 16: completing a destructive tool's confirmation in tests
// (src/security/confirm.ts), the way a person would.
//
// A client without elicitation (the SDK Client the tests use, and plain rpc
// calls) gets the two-call fallback: the first call answers "Confirmation
// needed" with a token, and the second sends the same arguments plus it.
// Tests that are about something else use these helpers to get past the
// confirmation; test/confirm.test.ts tests the confirmation itself.

import type { Client } from "@modelcontextprotocol/client";
import { expect } from "vitest";
import { rpc, type Rpc } from "./tasks";

type ToolResult = { isError?: boolean; content?: unknown; structuredContent?: unknown };

// The token inside a "Confirmation needed" answer, or undefined.
export function confirmationToken(result: ToolResult | undefined): string | undefined {
  const text = JSON.stringify(result?.content ?? "");
  return /\\"confirmation\\": \\"([^"\\]+)\\"/.exec(text)?.[1];
}

// What client.callTool answers, so callers keep the SDK's types.
type CallResult = Awaited<ReturnType<Client["callTool"]>>;

// Calls a confirmed tool through an SDK Client and confirms it.
export async function callConfirmed(client: Client, name: string, args: Record<string, unknown>): Promise<CallResult> {
  const first = await client.callTool({ name, arguments: args });
  const token = confirmationToken(first as ToolResult);
  if (token === undefined) return first; // refused before asking (role, limit, not found, ...)
  return client.callTool({ name, arguments: { ...args, confirmation: token } });
}

// The same over raw JSON-RPC (test/helpers/tasks.ts), for tests that need the HTTP answer.
export async function rpcConfirmed(token: string, name: string, args: Record<string, unknown>): Promise<Rpc> {
  const first = await rpc(token, "tools/call", { name, arguments: args }, { tasks: false });
  const confirmation = confirmationToken(first.result as ToolResult | undefined);
  if (confirmation === undefined) return first;
  return rpc(token, "tools/call", { name, arguments: { ...args, confirmation } }, { tasks: false });
}

// Answers a form-mode confirmation: the first call must ask (input_required),
// then the retry carries the typed text and the sealed requestState back.
export async function rpcConfirmWithForm(token: string, name: string, args: Record<string, unknown>, typed: string): Promise<Rpc> {
  const first = await rpc(token, "tools/call", { name, arguments: args }, { tasks: false, elicitation: true });
  expect(first.result?.resultType, JSON.stringify(first)).toBe("input_required");
  return rpc(
    token,
    "tools/call",
    {
      name,
      arguments: args,
      inputResponses: { confirm: { action: "accept", content: { typed } } },
      requestState: first.result?.requestState,
    },
    { tasks: false, elicitation: true },
  );
}
