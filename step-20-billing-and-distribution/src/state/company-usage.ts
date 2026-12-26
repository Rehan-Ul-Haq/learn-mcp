// CompanyUsage: one Durable Object per company (step 20). It counts what the
// company has used this month and decides whether the next call fits its plan.
//
// Its name is org:<orgId> (companyObjectName, src/tenant/names.ts), and only
// src/state/company-usage-client.ts makes that name, from the verified company.
// Everyone in the company, in every app, reaches this same object, so their
// calls add up in one place, and no other company's ever do.
//
// Why a Durable Object: two calls at the same moment must not both take the
// last one. Cloudflare runs one instance per name, and reading the count,
// checking it and writing it happen here with no await in between, so calls
// are taken strictly one after the other. Workers KV can be a minute out of
// date, and counting rows in Neon would let both calls read the same number.
//
// Rules this class keeps, like UserState:
//   - It stores nothing that names the company: its own name decides that.
//   - It never calls Neon or anything else outside itself. The plan it holds is
//     a COPY: the Worker reads it from Neon and hands it over (src/billing/gate.ts).
//   - State lives in its SQLite storage, never in class fields.

import { DurableObject } from "cloudflare:workers";

export const METERS = ["tool_calls", "report_months", "import_rows"] as const;
export type Meter = (typeof METERS)[number];
export type Amounts = Partial<Record<Meter, number>>;

// A company's plan and its limits, as copied from Neon.
export interface PlanCopy {
  planId: string;
  name: string;
  rank: number;
  version: number; // goes up on every change in Neon (company_plans.version)
  limits: Record<Meter, number>;
}

// How old the copy may be. The webhook hands over a new one at once, so this
// is only the safety net for the time that fails.
export const PLAN_COPY_MS = 10 * 60_000;

export type Usage = { plan: PlanCopy; used: Record<Meter, number> };
export type Taken =
  | ({ status: "ok" } & Usage)
  | ({ status: "over"; meter: Meter } & Usage) // nothing was counted
  | { status: "plan_needed" }; // no copy, or too old: call again with the plan

export class CompanyUsage extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS plan (
          id         INTEGER PRIMARY KEY CHECK (id = 1), -- one plan per company
          copy       TEXT NOT NULL,                      -- PlanCopy as JSON
          version    INTEGER NOT NULL,
          checked_at INTEGER NOT NULL                    -- ms; when it was last read from Neon
        );
        CREATE TABLE IF NOT EXISTS usage (
          month TEXT NOT NULL,                           -- YYYY-MM
          meter TEXT NOT NULL,
          used  INTEGER NOT NULL CHECK (used >= 0),
          PRIMARY KEY (month, meter)
        );
      `);
    });
  }

  // Takes the amounts from the month's limits: all of them, or none.
  async take(month: string, amounts: Amounts, plan?: PlanCopy, now: number = Date.now()): Promise<Taken> {
    return this.ctx.storage.transactionSync((): Taken => {
      if (plan) this.savePlan(plan, now);
      const current = this.freshPlan(now);
      if (current === null) return { status: "plan_needed" };
      const used = this.readUsed(month);
      for (const meter of METERS) {
        const amount = amounts[meter] ?? 0;
        if (amount > 0 && used[meter] + amount > current.limits[meter]) return { status: "over", meter, plan: current, used };
      }
      for (const meter of METERS) {
        const amount = amounts[meter] ?? 0;
        if (amount <= 0) continue;
        used[meter] += amount;
        this.ctx.storage.sql.exec(
          "INSERT INTO usage (month, meter, used) VALUES (?, ?, ?) ON CONFLICT (month, meter) DO UPDATE SET used = excluded.used",
          month,
          meter,
          used[meter],
        );
      }
      // Last month's count stays, for a call that ends just after midnight.
      this.ctx.storage.sql.exec("DELETE FROM usage WHERE month < ?", monthBefore(month));
      return { status: "ok", plan: current, used };
    });
  }

  // Returns what a call took but didn't use. Never below zero.
  async giveBack(month: string, amounts: Amounts): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      for (const meter of METERS) {
        this.ctx.storage.sql.exec("UPDATE usage SET used = max(0, used - ?) WHERE month = ? AND meter = ?", amounts[meter] ?? 0, month, meter);
      }
    });
  }

  // The webhook changed the plan in Neon: use it from the next call on.
  async setPlan(plan: PlanCopy, now: number = Date.now()): Promise<void> {
    this.savePlan(plan, now);
  }

  // An older version never replaces a newer one: a slow request may arrive
  // with the plan it read before the webhook changed it.
  private savePlan(plan: PlanCopy, now: number): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO plan (id, copy, version, checked_at) VALUES (1, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET copy = excluded.copy, version = excluded.version, checked_at = excluded.checked_at
          WHERE excluded.version >= plan.version`,
      JSON.stringify(plan),
      plan.version,
      now,
    );
  }

  private freshPlan(now: number): PlanCopy | null {
    const [row] = this.ctx.storage.sql.exec<{ copy: string; checked_at: number }>("SELECT copy, checked_at FROM plan WHERE id = 1").toArray();
    return row && now - row.checked_at < PLAN_COPY_MS ? (JSON.parse(row.copy) as PlanCopy) : null;
  }

  private readUsed(month: string): Record<Meter, number> {
    const used: Record<Meter, number> = { tool_calls: 0, report_months: 0, import_rows: 0 };
    for (const row of this.ctx.storage.sql.exec<{ meter: Meter; used: number }>("SELECT meter, used FROM usage WHERE month = ?", month)) {
      used[row.meter] = row.used;
    }
    return used;
  }
}

// "2027-01" → "2026-12". Written YYYY-MM, so months compare as text.
export function monthBefore(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return m === 1 ? `${year - 1}-12` : `${year}-${String(m - 1).padStart(2, "0")}`;
}
export function monthAfter(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, "0")}`;
}
