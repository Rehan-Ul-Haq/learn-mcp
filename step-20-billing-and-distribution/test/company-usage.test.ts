// The CompanyUsage Durable Object (step 20) on its own: counting, refusing and
// giving back. No Neon: the plan is handed to it, as src/billing/gate.ts does.

import { describe, expect, it } from "vitest";
import { type CompanyUsage, monthAfter, monthBefore, PLAN_COPY_MS, type PlanCopy } from "../src/state/company-usage";
import { companyUsage } from "../src/state/company-usage-client";
import { companyObjectName, tenantObjectName } from "../src/tenant/names";

const PLAN: PlanCopy = { planId: "free", name: "Free", rank: 0, version: 1, limits: { tool_calls: 10, report_months: 12, import_rows: 100 } };
const MONTH = "2026-12";
const fresh = async (plan = PLAN): Promise<DurableObjectStub<CompanyUsage>> => {
  const object = companyUsage({ orgId: `co-${crypto.randomUUID()}` });
  await object.setPlan(plan);
  return object;
};

describe("a company's usage object", () => {
  it("is named from the company alone, so everyone in it shares one", () => {
    expect(companyObjectName({ orgId: "acme" })).toBe("org:acme");
    expect(companyObjectName({ orgId: "acme" })).not.toBe(tenantObjectName({ orgId: "acme", userId: "u" }));
    expect(() => companyObjectName({ orgId: "acme:user:u" })).toThrow();
  });

  it("lets exactly the limit through when twenty calls arrive at once", async () => {
    const object = await fresh();
    const taken = await Promise.all(Array.from({ length: 20 }, () => object.take(MONTH, { tool_calls: 1 })));
    expect(taken.filter((t) => t.status === "ok")).toHaveLength(10);
    expect(taken.filter((t) => t.status === "over")).toHaveLength(10);
  });

  it("takes all the amounts or none of them", async () => {
    const object = await fresh();
    expect(await object.take(MONTH, { tool_calls: 1, report_months: 13 })).toMatchObject({ status: "over", meter: "report_months" });
    expect(await object.take(MONTH, {})).toMatchObject({ used: { tool_calls: 0, report_months: 0 } });
  });

  it("starts again each month, and gives back to the month a call took from", async () => {
    const object = await fresh();
    await object.take(MONTH, { tool_calls: 10 });
    expect((await object.take(MONTH, { tool_calls: 1 })).status).toBe("over");
    expect(await object.take("2027-01", { tool_calls: 1 })).toMatchObject({ status: "ok", used: { tool_calls: 1 } });
    await object.giveBack(MONTH, { tool_calls: 1 });
    expect(await object.take("2027-01", {})).toMatchObject({ used: { tool_calls: 1 } });
    await object.giveBack("2027-01", { tool_calls: 5 }); // never below zero
    expect(await object.take("2027-01", {})).toMatchObject({ used: { tool_calls: 0 } });
  });

  it("asks for the plan when it has none, or one it hasn't checked for ten minutes", async () => {
    const object = companyUsage({ orgId: `co-${crypto.randomUUID()}` });
    expect(await object.take(MONTH, { tool_calls: 1 })).toEqual({ status: "plan_needed" });
    expect((await object.take(MONTH, { tool_calls: 1 }, PLAN)).status).toBe("ok");
    expect(await object.take(MONTH, { tool_calls: 1 }, undefined, Date.now() + PLAN_COPY_MS)).toEqual({ status: "plan_needed" });
  });

  it("uses a new plan at once, and never goes back to an older version of it", async () => {
    const object = await fresh();
    await object.take(MONTH, { tool_calls: 10 });
    const pro = { ...PLAN, planId: "pro", name: "Pro", rank: 1, version: 2, limits: { ...PLAN.limits, tool_calls: 20 } };
    await object.setPlan(pro);
    // A slow request that read the old plan before the change.
    expect(await object.take(MONTH, { tool_calls: 1 }, PLAN)).toMatchObject({ status: "ok", plan: { name: "Pro" }, used: { tool_calls: 11 } });
  });

  it("counts months across a new year", () => {
    expect([monthBefore("2027-01"), monthAfter("2026-12"), monthBefore("2026-10"), monthAfter("2026-08")]).toEqual(["2026-12", "2027-01", "2026-09", "2026-09"]);
  });
});
