// How a sales report's row (and its run, while it is being built) becomes an
// MCP task: src/tasks/report-task.ts, a pure function, checked status by
// status. test/report-tasks.test.ts drives the same mapping end to end.

import { describe, expect, it } from "vitest";
import { describePeriod, isLarge, monthKeys, monthsIn, periodDates, periodFromDates, periodProblem } from "../src/reports/period";
import { ANSWER_RECEIVED_STEP } from "../src/reports/store";
import type { SalesReport } from "../src/reports/totals";
import { CONFIRM_KEY, reportTask, type TaskRow, TASK_TTL_MS } from "../src/tasks/report-task";

const ID = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";
const row = (over: Partial<TaskRow>): TaskRow => ({
  report_id: ID,
  status: "running",
  status_reason: null,
  current_step: null,
  confirm_orders: null,
  period_from: "2025-07-01",
  period_to: "2027-01-01",
  totals: null,
  created_at: "2026-12-22T10:00:00.000Z",
  updated_at: "2026-12-22T10:00:05.000Z",
  ...over,
});
const report: SalesReport = {
  period: { from: "2025-07", to: "2026-12" },
  orders: 3,
  units: 6,
  revenue: 1800,
  months: [{ name: "2025-07", orders: 3, units: 6, revenue: 1800 }],
  products: [{ name: "Green Tea", orders: 3, units: 6, revenue: 1800 }],
  customers: [{ name: "Test Mart", orders: 3, units: 6, revenue: 1800 }],
  product_count: 1,
  customer_count: 1,
  other_products_revenue: 0,
  other_customers_revenue: 0,
};

describe("a report as an MCP task", () => {
  it("is working while it is built, with the run's step as its progress", () => {
    const task = reportTask(row({ current_step: "reading orders: page 3 of 7" }), { status: "running", error: null });
    expect(task).toMatchObject({
      taskId: ID,
      status: "working",
      statusMessage: "Reading orders: page 3 of 7.",
      createdAt: "2026-12-22T10:00:00.000Z",
      lastUpdatedAt: "2026-12-22T10:00:05.000Z",
      ttlMs: TASK_TTL_MS,
    });
    expect(task.result).toBeUndefined();
  });

  it("asks for the size with an elicitation form while it waits for confirmation", () => {
    const task = reportTask(row({ status: "awaiting_confirmation", confirm_orders: 1234 }), { status: "waiting", error: null });
    expect(task.status).toBe("input_required");
    const question = task.inputRequests?.[CONFIRM_KEY];
    expect(question?.method).toBe("elicitation/create");
    expect(question?.params).toMatchObject({ mode: "form", requestedSchema: { required: ["confirm"] } });
    expect(question?.params.message).toContain("July 2025 to December 2026 (18 months), 1,234 orders");
  });

  it("is working again once the answer has been received, so the question isn't asked twice", () => {
    const task = reportTask(row({ status: "awaiting_confirmation", confirm_orders: 5, current_step: ANSWER_RECEIVED_STEP }), null);
    expect(task.status).toBe("working");
    expect(task.inputRequests).toBeUndefined();
  });

  it("is completed with the saved report once the totals are saved, whatever happens to its approval", () => {
    for (const status of ["awaiting_approval", "published", "expired", "refused"]) {
      const task = reportTask(row({ status, totals: report }), null);
      expect(task.status, status).toBe("completed");
      expect(task.result?.isError, status).toBeFalsy();
      expect(task.result?.structuredContent, status).toEqual({ report_id: ID, report });
    }
  });

  it("is completed with an error result when it was refused before it was built", () => {
    const task = reportTask(row({ status: "refused", status_reason: "Stopped: the period has more than 20000 orders." }), null);
    expect(task.status).toBe("completed");
    expect(task.result?.isError).toBe(true);
  });

  it("is cancelled with its reason, or when its run was terminated", () => {
    expect(reportTask(row({ status: "cancelled", status_reason: "Cancelled: you cancelled it." }), null)).toMatchObject({
      status: "cancelled",
      statusMessage: "Cancelled: you cancelled it.",
    });
    expect(reportTask(row({}), { status: "terminated", error: null }).status).toBe("cancelled");
  });

  it("is failed, with a JSON-RPC error, when the build failed or its run errored", () => {
    expect(reportTask(row({ status: "failed", status_reason: "The report couldn't be built." }), null)).toMatchObject({
      status: "failed",
      error: { code: -32603, message: "The report couldn't be built." },
    });
    expect(reportTask(row({}), { status: "errored", error: "DatabaseError: timeout" }).status).toBe("failed");
  });
});

describe("report periods", () => {
  it("counts months, lists them, and turns them into the SQL's dates and back", () => {
    const period = { from: "2025-07", to: "2026-12" };
    expect(monthsIn(period)).toBe(18);
    expect(isLarge(period)).toBe(true);
    expect(isLarge({ from: "2024-01", to: "2024-12" })).toBe(false);
    expect(monthKeys(period)).toHaveLength(18);
    expect(monthKeys(period)[17]).toBe("2026-12");
    expect(periodDates(period)).toEqual({ from: "2025-07-01", to: "2027-01-01" });
    expect(periodFromDates("2025-07-01", "2027-01-01")).toEqual(period);
    expect(describePeriod({ from: "2024-01", to: "2024-12" })).toBe("2024");
  });

  it("refuses a backwards, too long, too early or future period", () => {
    expect(periodProblem({ from: "2025-07", to: "2026-12" }, "2026-12")).toBeNull();
    expect(periodProblem({ from: "2026-03", to: "2026-01" }, "2026-12")).toMatch(/after/);
    expect(periodProblem({ from: "2024-01", to: "2026-02" }, "2026-12")).toMatch(/at most 24/);
    expect(periodProblem({ from: "1999-12", to: "2000-03" }, "2026-12")).toMatch(/too early/);
    expect(periodProblem({ from: "2026-11", to: "2027-01" }, "2026-12")).toMatch(/hasn't started/);
  });
});
