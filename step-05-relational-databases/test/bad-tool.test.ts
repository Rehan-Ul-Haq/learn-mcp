import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { registerBadSave } from "../src/examples/bad-create-note";
import { connectClient } from "./helpers/oauth";

// Puts the bad and good versions of "create a note" side by side, to back up
// the claims in bad-vs-good-tool.md with real results.

// A throwaway server with only the bad tool. It is never deployed.
const badHandler = createMcpHandler(
  () => {
    const server = new McpServer({ name: "bad-example", version: "0.0.0" });
    registerBadSave(server, env.NOTES);
    return server;
  },
  { route: "/mcp" },
);

async function connect(fetchFn: (request: Request) => Promise<Response>): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL("http://example.com/mcp"), {
    fetch: (input, init) => fetchFn(new Request(input, init)),
  });
  const client = new Client({ name: "bad-vs-good-test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

const connectBad = () => connect((request) => badHandler.fetch(request));
// The real server needs a signed-in user since step 4 (the bad throwaway
// server above has no auth at all, which is one more thing wrong with it).
const connectGood = () => connectClient();

describe("bad 'save' vs good 'create_note'", () => {
  it("the bad tool gives the model nothing to go on", async () => {
    const bad = await connectBad();
    const good = await connectGood();
    try {
      const [badTool] = (await bad.listTools()).tools;
      expect(badTool?.name).toBe("save");
      expect(badTool?.description).toBeUndefined();
      expect(badTool?.annotations).toBeUndefined();

      const goodTool = (await good.listTools()).tools.find((t) => t.name === "create_note");
      expect(goodTool?.description).toContain("Use this when");
      expect(goodTool?.annotations?.readOnlyHint).toBe(false);
    } finally {
      await bad.close();
      await good.close();
    }
  });

  it("the bad tool silently accepts input the good tool rejects", async () => {
    const bad = await connectBad();
    const good = await connectGood();
    try {
      // An empty note, and a type the rest of the system doesn't know.
      const badEmpty = await bad.callTool({ name: "save", arguments: { text: "" } });
      const badKind = await bad.callTool({ name: "save", arguments: { text: "Lunch with Ali", type: "lunch" } });
      expect(badEmpty.isError).toBeFalsy();
      expect(badKind.isError).toBeFalsy();

      const goodEmpty = await good.callTool({ name: "create_note", arguments: { title: "", body: "" } });
      const goodKind = await good.callTool({
        name: "create_note",
        arguments: { title: "Lunch with Ali", body: "Lunch with Ali", kind: "lunch" },
      });
      expect(goodEmpty.isError).toBe(true);
      expect(goodKind.isError).toBe(true);
    } finally {
      await bad.close();
      await good.close();
    }
  });

  it("the bad tool returns no ID, so the model can't refer to the note again", async () => {
    const bad = await connectBad();
    const good = await connectGood();
    try {
      const badResult = await bad.callTool({ name: "save", arguments: { text: "Price list by Friday" } });
      expect(badResult.content).toEqual([{ type: "text", text: "ok" }]);
      expect(badResult.structuredContent).toBeUndefined();

      const goodResult = await good.callTool({
        name: "create_note",
        arguments: { title: "Price list by Friday", body: "Ali wants the price list by Friday." },
      });
      expect((goodResult.structuredContent as { id: string }).id).toMatch(/^\d{13}-[0-9a-f]{8}$/);
    } finally {
      await bad.close();
      await good.close();
    }
  });
});
