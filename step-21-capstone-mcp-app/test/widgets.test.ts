// The screens as Claude or ChatGPT finds them: which tools point to one, the
// ui:// pages the host then reads, and what is in them. How they look and what a
// click does is checked in a browser (npm run widgets:preview).

import type { Client } from "@modelcontextprotocol/client";
import { RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY } from "@modelcontextprotocol/ext-apps/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_ITEMS, MAX_UNITS } from "../src/inventory/shared";
import { DASHBOARD_PARTS, MAX_ORDER_LINES, MAX_ORDER_UNITS } from "../src/widgets/contracts";
import { DASHBOARD_URI, ORDER_CARD_URI, REORDER_FORM_URI, STOCK_TABLE_URI } from "../src/widgets/uris";
import { connectNewUser, mcpClient } from "./helpers/oauth";

// Which tool shows which screen. Every other tool answers in text.
const LINKS: Record<string, string> = {
  list_stock: STOCK_TABLE_URI,
  open_reorder_form: REORDER_FORM_URI,
  show_inventory_dashboard: DASHBOARD_URI,
  get_purchase_order: ORDER_CARD_URI,
  create_purchase_order: ORDER_CARD_URI,
  mark_purchase_order_sent: ORDER_CARD_URI,
  receive_purchase_order: ORDER_CARD_URI,
  approve_purchase_order: ORDER_CARD_URI,
  cancel_purchase_order: ORDER_CARD_URI,
};
const SCREENS = [...new Set(Object.values(LINKS))];
const NO_OUTSIDE_DOMAINS = { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] };
const MAX_BYTES = 600 * 1024; // the same limit as scripts/build-widgets.ts

describe("the screens", { timeout: 60_000 }, () => {
  let ana: Client; // two people in two different companies
  let bilal: Client;
  beforeAll(async () => {
    [ana, bilal] = await Promise.all([1, 2].map(async () => mcpClient((await connectNewUser()).accessToken)));
  }, 60_000);
  afterAll(async () => {
    await Promise.all([ana, bilal].map((client) => client?.close()));
  });

  it("are linked from the right tools, by the standard key and the older one", async () => {
    const { tools } = await ana.listTools();
    for (const tool of tools) {
      expect((tool._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri, tool.name).toBe(LINKS[tool.name]);
      expect(tool._meta?.[RESOURCE_URI_META_KEY], tool.name).toBe(LINKS[tool.name]);
    }
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(Object.keys(LINKS)));
  });

  // A model sees tool descriptions, never a screen, so each has to say what
  // appears and when another tool is the better choice.
  it("are described to the model, each tool naming the ones it could be confused with", async () => {
    const { tools } = await ana.listTools();
    const says = (name: string) => tools.find((t) => t.name === name)!.description!;
    expect(says("list_stock")).toMatch(/^Show a table/);
    expect(says("open_reorder_form")).toMatch(/^Show a form/);
    expect(says("get_purchase_order")).toMatch(/^Show one order on a card/);
    expect(says("show_inventory_dashboard")).toMatch(/^Show one screen/);
    const pointsTo: Record<string, string[]> = {
      list_stock: ["open_reorder_form", "get_product", "show_inventory_dashboard"],
      open_reorder_form: ["list_stock", "get_purchase_order", "create_purchase_order"],
      show_inventory_dashboard: ["list_stock", "list_purchase_orders", "open_reorder_form"],
      list_purchase_orders: ["get_purchase_order", "show_inventory_dashboard"],
      create_purchase_order: ["open_reorder_form"],
    };
    for (const [name, others] of Object.entries(pointsTo)) for (const other of others) expect(says(name), name).toContain(other);
    const parts = JSON.stringify(tools.find((t) => t.name === "show_inventory_dashboard")!.inputSchema);
    for (const part of DASHBOARD_PARTS) expect(parts).toContain(`${part}: `);
  });

  it("are listed as MCP Apps pages that may reach no outside domain", async () => {
    const { resources } = await ana.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual([...SCREENS].sort());
    for (const { uri, mimeType, description, _meta } of resources) {
      expect(mimeType, uri).toBe(RESOURCE_MIME_TYPE);
      expect(description, uri).toMatch(/Shown with .*Built from: /);
      expect((_meta?.ui as { csp?: unknown }).csp, uri).toEqual(NO_OUTSIDE_DOMAINS);
    }
  });

  it.each(SCREENS)("%s is one self-contained page, the same for every company", async (uri) => {
    const [mine, theirs] = await Promise.all([ana.readResource({ uri }), bilal.readResource({ uri })]);
    expect(JSON.stringify(mine.contents)).toBe(JSON.stringify(theirs.contents));
    const [page] = mine.contents;
    expect(page.mimeType).toBe(RESOURCE_MIME_TYPE);
    const ui = page._meta?.ui as { csp?: unknown; permissions?: unknown };
    expect(ui.csp).toEqual(NO_OUTSIDE_DOMAINS);
    // Only the pages with a Copy button ask for anything, and only the clipboard.
    expect(ui.permissions).toEqual([ORDER_CARD_URI, REORDER_FORM_URI].includes(uri) ? { clipboardWrite: {} } : undefined);
    const html = "text" in page ? page.text : "";
    expect(html.toLowerCase().startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('<script type="module"'); // React and our code, inlined
    expect(html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(html).not.toMatch(/<link\b[^>]*\bhref\s*=/i);
    expect(html).not.toMatch(/\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i);
    expect(new TextEncoder().encode(html).length).toBeLessThan(MAX_BYTES);
  });

  it("refuses an address that isn't one of them", async () => {
    for (const uri of ["ui://stockroom/admin.html", `${STOCK_TABLE_URI}?org=someone-else`, "file:///etc/passwd"]) {
      await expect(ana.readResource({ uri }), uri).rejects.toThrow();
    }
  });
});

it("the reorder form has the same limits as the tool that saves", () => {
  expect([MAX_ORDER_LINES, MAX_ORDER_UNITS]).toEqual([MAX_ITEMS, MAX_UNITS]);
});
