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
    const names = Array.from({ length: 20 }, (_, i) => `Person-${i + 1}`);

    // Fire all 20 calls at once. Each one is a separate HTTP POST to /mcp, all
    // handled by the same Worker isolate at the same time.
    const results = await Promise.all(
      names.map((name) => client.callTool({ name: "greet", arguments: { name } })),
    );

    results.forEach((result, i) => {
      const name = names[i];
      expect(result.isError).toBeFalsy();

      // The client types structuredContent loosely; greet's outputSchema says
      // it is { greeting: string }.
      const greeting = (result.structuredContent as { greeting?: string } | undefined)?.greeting;
      expect(greeting).toBe(`Hello, ${name}! Welcome to Stockroom's MCP server.`);
      expect(result.content).toEqual([{ type: "text", text: greeting }]);

      // No other caller's name leaked into this response.
      for (const other of names) {
        if (other !== name) expect(String(greeting)).not.toContain(`${other}!`);
      }
    });

    await client.close();
  });
});
