// The names and messages that carry the company (src/tenant/names.ts).

import { describe, expect, it } from "vitest";
import { tenantEnvelopeSchema, tenantUserName } from "../src/tenant/names";

const ana = { orgId: "org_indus", userId: "user_ana" };

describe("tenantUserName", () => {
  it("names one user in one company", () => {
    expect(tenantUserName(ana)).toBe("org:org_indus:user:user_ana");
    expect(tenantUserName({ ...ana, orgId: "org_margalla" })).toBe("org:org_margalla:user:user_ana");
  });

  it("refuses an ID that could reach into another name, without repeating it", () => {
    expect(() => tenantUserName({ orgId: "org_indus", userId: "a:user:b" })).toThrow("malformed");
    for (const orgId of ["", "org_indus:x", "x".repeat(65)]) expect(() => tenantUserName({ orgId, userId: "user_ana" })).toThrow(/^A company or user ID is malformed$/);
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
    ["a role (the handler must look up the current one)", { ...envelope, role: "manager" }],
  ])("refuses %s", (_label, message) => {
    expect(tenantEnvelopeSchema.safeParse(message).success).toBe(false);
  });
});
