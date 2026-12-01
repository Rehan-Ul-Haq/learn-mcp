// Each user sees only their own notes, and admin-only tools refuse members.
// Every user here connects through the real OAuth flow (test/helpers/oauth.ts),
// so these tests go through the same token checks production uses.

import { type Client, ProtocolError } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { connectMemberOf, connectNewUser, mcpClient } from "./helpers/oauth";

async function createNote(client: Client, title: string): Promise<string> {
  const result = await client.callTool({ name: "create_note", arguments: { title, body: `Body of ${title}` } });
  expect(result.isError).toBeFalsy();
  return (result.structuredContent as { id: string }).id;
}

async function listedIds(client: Client): Promise<string[]> {
  const result = await client.callTool({ name: "list_notes", arguments: { limit: 50 } });
  return (result.structuredContent as { notes: { id: string }[] }).notes.map((n) => n.id);
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("notes are private to the user who saved them", () => {
  // Same company, two people: the closest neighbours, so the strictest test.
  it("a colleague in the same company can't list, read, open or delete my note", async () => {
    const ana = await connectNewUser();
    const bilal = await connectMemberOf(ana.orgId);
    expect(bilal.orgId).toBe(ana.orgId);

    const anaClient = await mcpClient(ana.accessToken);
    const bilalClient = await mcpClient(bilal.accessToken);
    try {
      const id = await createNote(anaClient, "Ana's private note");

      expect(await listedIds(bilalClient)).not.toContain(id);

      // Same answer as an ID that never existed: not even "it's someone else's".
      const read = await bilalClient.callTool({ name: "get_note", arguments: { id } });
      expect(read.isError).toBe(true);
      expect(JSON.stringify(read.content)).toContain("No note has the ID");

      const resource = await errorOf(bilalClient.readResource({ uri: `note://${id}` }));
      expect(resource).toBeInstanceOf(ProtocolError);
      expect((resource as ProtocolError).code).toBe(-32602);
      const { resources } = await bilalClient.listResources();
      expect(resources.map((r) => r.uri)).not.toContain(`note://${id}`);

      const deleted = await bilalClient.callTool({ name: "delete_note", arguments: { id } });
      expect(deleted.isError).toBe(true);

      // Still there for Ana.
      const mine = await anaClient.callTool({ name: "get_note", arguments: { id } });
      expect(mine.isError).toBeFalsy();
      expect(mine.structuredContent).toMatchObject({ id, title: "Ana's private note" });
    } finally {
      await anaClient.close();
      await bilalClient.close();
    }
  });

  it("stores the note under org:<orgId>:user:<userId>:note:<noteId>", async () => {
    const { accessToken, userId, orgId } = await connectNewUser();
    const client = await mcpClient(accessToken);
    try {
      const id = await createNote(client, "Key check");
      expect(await env.NOTES.get(`org:${orgId}:user:${userId}:note:${id}`)).not.toBeNull();
      // Nothing written under the old, unscoped step 3 key.
      expect(await env.NOTES.get(`note:${id}`)).toBeNull();
    } finally {
      await client.close();
    }
  });
});

describe("list_company_members is for admins only", () => {
  it("lists the company's people for an admin", async () => {
    const ana = await connectNewUser();
    const bilal = await connectMemberOf(ana.orgId);
    const client = await mcpClient(ana.accessToken);
    try {
      const result = await client.callTool({ name: "list_company_members", arguments: {} });
      expect(result.isError).toBeFalsy();
      const { members } = result.structuredContent as { members: { userId: string; role: string }[] };
      expect(members).toEqual([
        expect.objectContaining({ userId: ana.userId, role: "admin" }),
        expect.objectContaining({ userId: bilal.userId, role: "member" }),
      ]);
    } finally {
      await client.close();
    }
  });

  it("refuses a member with a clear 403-style error, and reads no data", async () => {
    const ana = await connectNewUser();
    const bilal = await connectMemberOf(ana.orgId);
    const client = await mcpClient(bilal.accessToken);
    try {
      const result = await client.callTool({ name: "list_company_members", arguments: {} });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      const [{ text }] = result.content as { type: string; text: string }[];
      expect(text).toContain("Forbidden (403)");
      expect(text).toContain('your role in this company is "member"');
      expect(text).not.toContain(ana.userId);
    } finally {
      await client.close();
    }
  });
});
