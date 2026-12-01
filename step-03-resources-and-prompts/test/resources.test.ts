import { Client, InMemoryTransport, ProtocolError, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";

// Same in-process client as notes.test.ts: requests go straight to the
// Worker's fetch handler, and KV is the local simulation. This client is
// pinned to the current 2026-07-28 protocol, so these tests cover it while
// notes.test.ts keeps covering the SDK client's default (2025) protocol.
async function connectClient(): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL("http://example.com/mcp"), {
    fetch: (input, init) => exports.default.fetch(new Request(input, init)),
  });
  const client = new Client(
    { name: "resources-test", version: "1.0.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(transport);
  return client;
}

async function createNote(client: Client, args: Record<string, string>): Promise<string> {
  const result = await client.callTool({ name: "create_note", arguments: args });
  return (result.structuredContent as { id: string }).id;
}

// Resolves with the error a promise rejects with, so we can check its code.
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the promise to reject");
}

describe("notes as resources", () => {
  it("publishes the note://{id} resource template", async () => {
    const client = await connectClient();
    try {
      const { resourceTemplates } = await client.listResourceTemplates();
      expect(resourceTemplates).toHaveLength(1);
      expect(resourceTemplates[0]).toMatchObject({ uriTemplate: "note://{id}", name: "note", mimeType: "text/markdown" });
    } finally {
      await client.close();
    }
  });

  it("lists a new note and reads its full text", async () => {
    const client = await connectClient();
    try {
      const id = await createNote(client, {
        title: "Resource test: price list",
        body: "Asked for the winter price list by Friday.",
        kind: "call",
        account: "Karachi Foods",
      });

      const { resources } = await client.listResources();
      const listed = resources.find((r) => r.uri === `note://${id}`);
      expect(listed).toMatchObject({ name: `note-${id}`, title: "Resource test: price list", mimeType: "text/markdown" });

      const { contents } = await client.readResource({ uri: `note://${id}` });
      expect(contents).toHaveLength(1);
      expect(contents[0]).toMatchObject({ uri: `note://${id}`, mimeType: "text/markdown" });
      const text = (contents[0] as { text: string }).text;
      expect(text).toContain("Resource test: price list (call, Karachi Foods,");
      expect(text).toContain("Asked for the winter price list by Friday.");
    } finally {
      await client.close();
    }
  });

  it("answers -32602 for a missing or malformed note URI", async () => {
    const client = await connectClient();
    try {
      for (const uri of ["note://0000000000000-deadbeef", "note://not-a-note-id"]) {
        const error = await rejection(client.readResource({ uri }));
        expect(error, uri).toBeInstanceOf(ProtocolError);
        expect((error as ProtocolError).code, uri).toBe(-32602);
      }
    } finally {
      await client.close();
    }
  });

  it("drops a deleted note from the list", async () => {
    const client = await connectClient();
    try {
      const id = await createNote(client, { title: "Resource test: to delete", body: "Temporary." });
      await client.callTool({ name: "delete_note", arguments: { id } });
      const { resources } = await client.listResources();
      expect(resources.map((r) => r.uri)).not.toContain(`note://${id}`);
    } finally {
      await client.close();
    }
  });

  // Whether a notification reaches a listening client is the SDK's job (and,
  // on Workers, only works within one isolate). What our code owns is calling
  // onNotesChanged at the right moments, so we build the server with a spy.
  // (A listen stream can't be tested in-process here: the test harness reads
  // it from a different request context, which the Workers runtime forbids.)
  it("calls onNotesChanged after a create or a real delete, never after a failed one", async () => {
    let changes = 0;
    const server = createServer({ onNotesChanged: () => changes++ });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "notify-test", version: "1.0.0" });
    await client.connect(clientTransport);
    try {
      const id = await createNote(client, { title: "Resource test: notify", body: "Created." });
      expect(changes).toBe(1);

      await client.callTool({ name: "delete_note", arguments: { id } });
      expect(changes).toBe(2);

      // A delete with a wrong ID changes nothing, so it must not notify.
      const again = await client.callTool({ name: "delete_note", arguments: { id } });
      expect(again.isError).toBe(true);
      expect(changes).toBe(2);

      // Reads never change the list.
      await client.callTool({ name: "list_notes", arguments: {} });
      await client.listResources();
      expect(changes).toBe(2);
    } finally {
      await client.close();
    }
  });
});
