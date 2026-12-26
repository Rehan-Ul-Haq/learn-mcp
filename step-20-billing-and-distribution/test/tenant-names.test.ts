// The names and messages that carry the company (src/tenant/names.ts).

import { describe, expect, it } from "vitest";
import { tenantEnvelopeSchema, tenantKey, tenantObjectName } from "../src/tenant/names";

const ana = { orgId: "org_indus", userId: "user_ana" };

describe("tenantKey", () => {
  it("starts with the company", () => {
    expect(tenantKey(ana, "settings")).toBe("org:org_indus:settings");
    expect(tenantKey(ana, "reports", "2026-12")).toBe("org:org_indus:reports:2026-12");
  });

  it("gives two companies different keys for the same thing", () => {
    expect(tenantKey({ orgId: "org_margalla" }, "settings")).not.toBe(tenantKey(ana, "settings"));
  });

  it.each(["", "a:b", "a/b", "a b", "ключ"])("refuses the part %j", (part) => {
    expect(() => tenantKey(ana, part)).toThrow("tenantKey");
  });

  it("refuses a key with nothing after the company, or too long for KV", () => {
    // @ts-expect-error at least one part is required
    expect(() => tenantKey(ana)).toThrow("tenantKey");
    expect(() => tenantKey(ana, "x".repeat(512))).toThrow("too long");
  });

  it.each(["", "org_indus:settings", "x".repeat(65)])("refuses the company ID %j, without repeating it", (orgId) => {
    expect(() => tenantKey({ orgId }, "settings")).toThrow(/^A company or user ID is malformed$/);
  });
});

describe("tenantObjectName", () => {
  it("names one object per user per company", () => {
    expect(tenantObjectName(ana)).toBe("org:org_indus:user:user_ana");
    expect(tenantObjectName({ ...ana, orgId: "org_margalla" })).toBe("org:org_margalla:user:user_ana");
  });

  it("refuses an ID that could reach into another name", () => {
    expect(() => tenantObjectName({ orgId: "org_indus", userId: "a:user:b" })).toThrow("malformed");
    expect(() => tenantObjectName({ orgId: "", userId: "user_ana" })).toThrow("malformed");
  });
});

describe("TenantEnvelope", () => {
  const envelope = { ...ana, requestId: "req-1" };

  it("accepts a company, a user and a request", () => {
    expect(tenantEnvelopeSchema.parse(envelope)).toEqual(envelope);
  });

  it.each([
    ["no company", { userId: "user_ana", requestId: "req-1" }],
    ["no user", { orgId: "org_indus", requestId: "req-1" }],
    ["no request", ana],
    ["a malformed company", { ...envelope, orgId: "org:indus" }],
    ["a role (the handler must look up the current one)", { ...envelope, role: "admin" }],
  ])("refuses %s", (_label, message) => {
    expect(tenantEnvelopeSchema.safeParse(message).success).toBe(false);
  });
});
