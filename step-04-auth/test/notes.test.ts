import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Connects a real MCP SDK v2 client to the Worker under test. The transport's
// fetch hands every HTTP request straight to our Worker's fetch handler, so
// nothing goes over the network. KV is the local simulation from wrangler.jsonc.
async function connectClient(): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL("http://example.com/mcp"), {
    fetch: (input, init) => exports.default.fetch(new Request(input, init)),
  });
  const client = new Client({ name: "notes-test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

type NoteResult = { id: string; title: string; body: string; kind: string; account: string | null; tags: string[] };
type ListResult = { notes: { id: string; title: string; tags: string[] }[]; nextCursor: string | null };

describe("notes tools", () => {
  it("lists exactly the four notes tools", async () => {
    const client = await connectClient();
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
    } finally {
      await client.close();
    }
  });

  it("declares the annotations hosts use for permission prompts", async () => {
    const client = await connectClient();
    try {
      const { tools } = await client.listTools();
      const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
      const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
      expect(byName.list_notes?.annotations).toEqual(readOnly);
      expect(byName.get_note?.annotations).toEqual(readOnly);
      expect(byName.create_note?.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      });
      expect(byName.delete_note?.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      });
      // Every tool promises typed output and has a title for the host's UI.
      for (const tool of tools) {
        expect(tool.outputSchema, tool.name).toBeDefined();
        expect(tool.title, tool.name).toBeTruthy();
      }
    } finally {
      await client.close();
    }
  });

  it("returns structured content and a short text summary from every tool", async () => {
    const client = await connectClient();
    try {
      const created = await client.callTool({
        name: "create_note",
        arguments: { title: "Shape check", body: "A body the summary should not repeat." },
      });
      const { id } = created.structuredContent as NoteResult;
      // create_note returns the summary, not the body it was just given.
      expect(created.structuredContent).not.toHaveProperty("body");

      const results = [
        created,
        await client.callTool({ name: "list_notes", arguments: { limit: 5 } }),
        await client.callTool({ name: "get_note", arguments: { id } }),
        await client.callTool({ name: "delete_note", arguments: { id } }),
      ];
      for (const result of results) {
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toBeTypeOf("object");
        const content = result.content as { type: string; text: string }[];
        expect(content).toHaveLength(1);
        expect(content[0]?.type).toBe("text");
        expect(content[0]?.text.length).toBeGreaterThan(0);
      }
    } finally {
      await client.close();
    }
  });

  it("creates, reads, lists and deletes a note", async () => {
    const client = await connectClient();
    try {
      const created = await client.callTool({
        name: "create_note",
        arguments: {
          title: "Price list requested for Friday",
          body: "Called Ali at Karachi Foods. He wants the new price list by Friday.",
          kind: "call",
          account: "Karachi Foods",
        },
      });
      expect(created.isError).toBeFalsy();
      const note = created.structuredContent as NoteResult;
      expect(note.id).toMatch(/^\d{13}-[0-9a-f]{8}$/);

      const read = await client.callTool({ name: "get_note", arguments: { id: note.id } });
      expect(read.isError).toBeFalsy();
      expect(read.structuredContent).toMatchObject({
        id: note.id,
        kind: "call",
        account: "Karachi Foods",
        body: "Called Ali at Karachi Foods. He wants the new price list by Friday.",
      });

      const listed = await client.callTool({ name: "list_notes", arguments: {} });
      expect((listed.structuredContent as ListResult).notes.map((n) => n.id)).toContain(note.id);

      const deleted = await client.callTool({ name: "delete_note", arguments: { id: note.id } });
      expect(deleted.structuredContent).toEqual({ id: note.id, title: "Price list requested for Friday" });

      // Gone now, and the error tells the model what to do next.
      const missing = await client.callTool({ name: "get_note", arguments: { id: note.id } });
      expect(missing.isError).toBe(true);
      expect(JSON.stringify(missing.content)).toContain("list_notes");
    } finally {
      await client.close();
    }
  });

  it("keeps all 20 notes from concurrent requests, because they live in KV", async () => {
    const client = await connectClient();
    try {
      // Each call is a separate HTTP POST, handled by a fresh McpServer.
      // Nothing is shared in memory, so every note must come back from KV.
      const titles = Array.from({ length: 20 }, (_, i) => `Concurrent note ${i + 1}`);
      const results = await Promise.all(
        titles.map((title) =>
          client.callTool({ name: "create_note", arguments: { title, body: `Body of ${title}` } }),
        ),
      );
      const ids = results.map((r) => (r.structuredContent as NoteResult).id);
      expect(new Set(ids).size).toBe(20);

      const listed = await client.callTool({ name: "list_notes", arguments: { limit: 50 } });
      const listedIds = (listed.structuredContent as ListResult).notes.map((n) => n.id);
      for (const id of ids) expect(listedIds).toContain(id);
    } finally {
      await client.close();
    }
  });

  it("rejects input that breaks the schema", async () => {
    const client = await connectClient();
    try {
      const badCalls = [
        { name: "create_note", arguments: { title: "", body: "Empty title" } },
        { name: "create_note", arguments: { title: "Two\nlines", body: "Title has a line break" } },
        { name: "create_note", arguments: { title: "Bad kind", body: "x", kind: "lunch" } },
        { name: "create_note", arguments: { title: "Bad tag", body: "x", tags: ["two words"] } },
        { name: "create_note", arguments: { title: "Too many tags", body: "x", tags: ["a", "b", "c", "d", "e", "f"] } },
        { name: "get_note", arguments: { id: "not-a-note-id" } },
        { name: "list_notes", arguments: { limit: 500 } },
      ];
      for (const call of badCalls) {
        const result = await client.callTool(call);
        expect(result.isError, JSON.stringify(call)).toBe(true);
      }
    } finally {
      await client.close();
    }
  });

  it("saves tags lowercased and without repeats, and shows them everywhere", async () => {
    const client = await connectClient();
    try {
      const created = await client.callTool({
        name: "create_note",
        arguments: { title: "Tagged note", body: "Renewal talk.", tags: ["Pricing", "renewal", "pricing"] },
      });
      expect(created.isError).toBeFalsy();
      const { id, tags } = created.structuredContent as NoteResult;
      expect(tags).toEqual(["pricing", "renewal"]);

      const read = await client.callTool({ name: "get_note", arguments: { id } });
      expect((read.structuredContent as NoteResult).tags).toEqual(["pricing", "renewal"]);
      expect(JSON.stringify(read.content)).toContain("[tags: pricing, renewal]");

      const listed = await client.callTool({ name: "list_notes", arguments: {} });
      const summary = (listed.structuredContent as ListResult).notes.find((n) => n.id === id);
      expect(summary?.tags).toEqual(["pricing", "renewal"]);
    } finally {
      await client.close();
    }
  });

  it("reads a note saved before tags existed as having no tags", async () => {
    // Written the way step 2 stored notes: no `tags` in the value or metadata.
    const id = "8000000000000-0abc1234";
    const metadata = { title: "Old note", kind: "general", account: null, createdAt: "2026-11-30T10:00:00.000Z" };
    await env.NOTES.put(`note:${id}`, JSON.stringify({ id, body: "From step 2.", ...metadata }), { metadata });

    const client = await connectClient();
    try {
      const read = await client.callTool({ name: "get_note", arguments: { id } });
      expect(read.isError).toBeFalsy();
      expect((read.structuredContent as NoteResult).tags).toEqual([]);

      const listed = await client.callTool({ name: "list_notes", arguments: { limit: 50 } });
      expect((listed.structuredContent as ListResult).notes.find((n) => n.id === id)?.tags).toEqual([]);
    } finally {
      await client.close();
    }
  });
});
