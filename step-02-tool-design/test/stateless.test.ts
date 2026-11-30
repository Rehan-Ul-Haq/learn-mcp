import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Connects a real MCP SDK v2 client to the Worker under test. The transport's
// fetch hands every HTTP request straight to our Worker's fetch handler, so
// nothing goes over the network.
async function connectClient(): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL("http://example.com/mcp"), {
    fetch: (input, init) => exports.default.fetch(new Request(input, init)),
  });
  const client = new Client({ name: "stateless-test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

describe("stateless /mcp server", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const client = await connectClient();
    try {
      const names = Array.from({ length: 20 }, (_, i) => `Person-${i + 1}`);

      // Fire all 20 calls at once. Each one is a separate HTTP POST to /mcp, all
      // handled by the same Worker isolate at the same time.
      const results = await Promise.all(
        names.map((name) => client.callTool({ name: "greet", arguments: { name } })),
      );

      // An exact match per response: if any request got another caller's
      // name (or failed), this fails.
      results.forEach((result, i) => {
        const expected = `Hello, ${names[i]}! Welcome to Stockroom's MCP server.`;
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toEqual({ greeting: expected });
        expect(result.content).toEqual([{ type: "text", text: expected }]);
      });
    } finally {
      await client.close();
    }
  });
});
