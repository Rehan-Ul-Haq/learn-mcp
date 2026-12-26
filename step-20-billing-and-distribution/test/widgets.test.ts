// Step 9's widgets, as Claude or ChatGPT finds them: which tools point to a
// screen, the ui:// resources the host then reads, and what is in them.
// Called through a real MCP client after a real sign-in. Needs no Neon:
// listing tools and reading resources touches no sales data.

import type { Client } from "@modelcontextprotocol/client";
import { RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY } from "@modelcontextprotocol/ext-apps/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import packageSource from "../package.json?raw";
import { MAX_FORM_CHOICES } from "../src/sales/catalog";
import { fitToBudget, summaryText } from "../src/tools/open-order-form";
import { RESULT_BUDGET, resultSize } from "../src/widgets/budget";
import type { OrderFormOutput } from "../src/widgets/contracts";
import { DASHBOARD_URI, ORDER_FORM_URI, ORDERS_TABLE_URI, PLAN_URI, SALES_CHART_URI, TASK_STATUS_URI } from "../src/widgets/uris";
import { call, connectNewUser, mcpClient } from "./helpers/oauth";

// Which tool shows which screen. Every other tool shows none.
const LINKS: Record<string, string> = {
  list_orders: ORDERS_TABLE_URI,
  get_sales_summary: SALES_CHART_URI,
  open_order_form: ORDER_FORM_URI,
  generate_sales_report: TASK_STATUS_URI, // step 14
  show_dashboard: DASHBOARD_URI, // step 19
  get_my_plan: PLAN_URI, // step 20
};
const WIDGETS = Object.values(LINKS);

// Step 16: the content security policy every widget declares, in the listing
// and on the page: every list empty, so the host allows no outside domain.
const NO_OUTSIDE_DOMAINS = { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] };

// Same limit as scripts/build-widgets.ts.
const MAX_BYTES = 600 * 1024;

describe("the widgets", { timeout: 30_000 }, () => {
  let ana: Client; // two people in two different companies
  let bilal: Client;

  beforeAll(async () => {
    ana = await mcpClient((await connectNewUser()).accessToken);
    bilal = await mcpClient((await connectNewUser()).accessToken);
  }, 60_000);

  afterAll(async () => {
    await Promise.all([ana, bilal].map((client) => client?.close()));
  });

  it("come from a server that gives its environment's name and this step's version", () => {
    const { name, version } = JSON.parse(packageSource) as { name: string; version: string };
    expect(ana.getServerVersion()).toMatchObject({ name: `${name}-dev`, version });
  });

  it("are linked from exactly six tools, by the standard key and the older one", async () => {
    const { tools } = await ana.listTools();
    for (const tool of tools) {
      const ui = (tool._meta?.ui ?? {}) as { resourceUri?: string };
      // The standard place (_meta.ui.resourceUri), and the older flat key some hosts still read.
      expect(ui.resourceUri, tool.name).toBe(LINKS[tool.name]);
      expect(tool._meta?.[RESOURCE_URI_META_KEY], tool.name).toBe(LINKS[tool.name]);
    }
    expect(tools.filter((tool) => LINKS[tool.name]).map((tool) => tool.name).sort()).toEqual(Object.keys(LINKS).sort());
  });

  it("are listed as MCP Apps resources", async () => {
    const { resources } = await ana.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual([...WIDGETS].sort());
    for (const resource of resources) {
      expect(resource.mimeType, resource.uri).toBe(RESOURCE_MIME_TYPE);
      expect(resource.description, resource.uri).toBeTruthy();
      expect((resource._meta?.ui as { csp?: unknown } | undefined)?.csp, resource.uri).toEqual(NO_OUTSIDE_DOMAINS);
    }
  });

  it.each(WIDGETS)("%s is one self-contained page that loads nothing from elsewhere", async (uri) => {
    const { contents } = await ana.readResource({ uri });
    expect(contents).toHaveLength(1);
    const [page] = contents;
    expect(page.uri).toBe(uri);
    expect(page.mimeType).toBe(RESOURCE_MIME_TYPE);
    const html = "text" in page ? page.text : "";
    expect(html.toLowerCase().startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("<script type=\"module\""); // React and our code, inlined
    // Nothing the host's sandbox would block (practice question 14).
    expect(html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(html).not.toMatch(/<link\b[^>]*\bhref\s*=/i);
    expect(html).not.toMatch(/\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i);
    expect(new TextEncoder().encode(html).length).toBeLessThan(MAX_BYTES);
    // Step 16: an explicit, empty csp: no outside domain, so the host keeps its strictest sandbox.
    expect((page._meta?.ui as { csp?: unknown } | undefined)?.csp).toEqual(NO_OUTSIDE_DOMAINS);
  });

  it("are the same page for every company: no data is in them", async () => {
    for (const uri of WIDGETS) {
      const [a, b] = await Promise.all([ana.readResource({ uri }), bilal.readResource({ uri })]);
      expect(JSON.stringify(a.contents), uri).toBe(JSON.stringify(b.contents));
    }
  });

  it("refuses an address that isn't one of them", async () => {
    for (const uri of ["ui://stockroom/admin.html", "ui://stockroom/orders-table.html?org=someone-else", "file:///etc/passwd"]) {
      await expect(ana.readResource({ uri }), uri).rejects.toThrow();
    }
  });
});

describe("the size of a result with a screen", () => {
  // Every name at the schema's limit: the worst catalog a company can have.
  const long = (prefix: string, i: number, length: number) => `${prefix} ${i} `.padEnd(length, "x");
  const worst = (): OrderFormOutput => ({
    customers: Array.from({ length: MAX_FORM_CHOICES }, (_, i) => ({
      name: long("Customer", i, 200),
      email: `${long("buyer", i, 60).replaceAll(" ", "")}@example.com`,
      city: long("City", i, 100),
    })),
    products: Array.from({ length: MAX_FORM_CHOICES }, (_, i) => ({
      name: long("Product", i, 200),
      category: long("Category", i, 100),
      list_price: 99_999_999.99,
    })),
    prefill: { customer: null, items: [] },
    truncated: { customers: false, products: false },
  });

  it("would pass the hosts' cap untrimmed, so the order form trims it", () => {
    const form = worst();
    expect(resultSize(summaryText(form), form)).toBeGreaterThan(RESULT_BUDGET);
  });

  it("is trimmed under the budget, keeps the order, and says which list was cut", () => {
    const form = fitToBudget(worst());
    expect(resultSize(summaryText(form), form)).toBeLessThanOrEqual(RESULT_BUDGET);
    expect(form.customers[0].name).toMatch(/^Customer 0 /);
    expect(form.products[0].name).toMatch(/^Product 0 /);
    expect(form.truncated.customers || form.truncated.products).toBe(true);
    expect(form.customers.length + form.products.length).toBeGreaterThan(MAX_FORM_CHOICES); // trimmed, not emptied
  });

  it("leaves a normal catalog alone", () => {
    const small = { ...worst(), customers: worst().customers.slice(0, 20), products: worst().products.slice(0, 20) };
    expect(fitToBudget(small)).toEqual(small);
  });
});

// ChatGPT now makes part of the connection from the user's browser on
// chatgpt.com. Its CORS preflight must pass, or the browser reports "Failed to
// fetch" after sign-in (found in step 9). Any other site stays refused.
describe("browser pages calling /mcp", () => {
  const preflight = (origin: string) =>
    call("/mcp", {
      method: "OPTIONS",
      headers: {
        host: "localhost:8787",
        origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization, content-type, mcp-protocol-version",
      },
    });

  it.each(["https://chatgpt.com", "https://claude.ai", "http://localhost:6274"])("lets %s through the preflight", async (origin) => {
    const response = await preflight(origin);
    expect(response.status, origin).toBeLessThan(300);
    expect(response.headers.get("access-control-allow-origin")).toBeTruthy();
  });

  it("still refuses any other site", async () => {
    const response = await preflight("https://evil.example");
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("Invalid Origin");
  });

  it("still needs a token, from an allowed site too", async () => {
    const response = await call("/mcp", {
      method: "POST",
      headers: { host: "localhost:8787", origin: "https://chatgpt.com", "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
  });
});
