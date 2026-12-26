// Puts a test company on a plan (step 20). A new company is on Free: 12 report
// months and 100 imported rows a month. The older tests are about reports and
// imports, not about plans, so they move their company to Team first.
//
// The row is written as the owner. In real life only Stripe's webhook changes it.

import { afterAll } from "vitest";
import { withOwnerDb } from "./db";

// Shared by test files that run at the same time, so their row stays.
const FIXTURES: ReadonlySet<string> = new Set(["demo_indus_traders", "demo_margalla_supplies", "retailer_test"]);
const made = new Set<string>();

export async function putOnPlan(orgId: string, plan: "free" | "pro" | "team" = "team"): Promise<void> {
  if (!FIXTURES.has(orgId)) made.add(orgId);
  await withOwnerDb((db) =>
    db.query(
      `INSERT INTO company_plans (org_id, plan_id) VALUES ($1, $2)
       ON CONFLICT (org_id) DO UPDATE SET plan_id = excluded.plan_id, version = company_plans.version + 1 WHERE company_plans.plan_id <> excluded.plan_id`,
      [orgId, plan],
    ),
  );
}

afterAll(async () => {
  if (made.size > 0) await withOwnerDb((db) => db.query("DELETE FROM company_plans WHERE org_id = ANY($1)", [[...made]]));
});
