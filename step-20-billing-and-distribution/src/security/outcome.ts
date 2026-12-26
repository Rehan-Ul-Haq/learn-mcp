// Step 16, instruction 6: how a tool call ended, for the audit log
// (src/security/audit.ts). A result that isn't plainly ok or an error says
// which it is in its _meta, under this key: a refusal by role or rule, a
// confirmation still to give, a rate limit, or (step 20) the company's plan.
// Clients may read it too.

import type { CallToolResult } from "@modelcontextprotocol/server";

export const OUTCOME_META_KEY = "com.stockroom/outcome";

// Step 17: which of our services failed, for the log line
// (src/observability/calls.ts). Only on an error result.
export const ERROR_TYPE_META_KEY = "com.stockroom/error_type";
export type ServiceError = "database" | "workers_ai" | "queue" | "workflow";

export function withErrorType<T extends CallToolResult>(result: T, type: ServiceError): T {
  return { ...result, _meta: { ...result._meta, [ERROR_TYPE_META_KEY]: type } };
}

export function errorTypeOf(result: unknown): string | undefined {
  const named = (result as { _meta?: Record<string, unknown> } | undefined)?._meta?.[ERROR_TYPE_META_KEY];
  return typeof named === "string" ? named : undefined;
}

export const OUTCOMES = ["ok", "error", "refused", "confirmation_needed", "input_required", "rate_limited", "plan_limit"] as const;
export type Outcome = (typeof OUTCOMES)[number];

// Adds the outcome to a result's _meta.
export function withOutcome<T extends CallToolResult>(result: T, outcome: Outcome): T {
  return { ...result, _meta: { ...result._meta, [OUTCOME_META_KEY]: outcome } };
}

// How a tool's answer ended: input_required (a form was asked for), the
// outcome it names, or ok / error by isError.
export function outcomeOf(result: unknown): Outcome {
  const r = result as { resultType?: string; isError?: boolean; _meta?: Record<string, unknown> } | undefined;
  if (r?.resultType === "input_required") return "input_required";
  const named = r?._meta?.[OUTCOME_META_KEY];
  if (typeof named === "string" && (OUTCOMES as readonly string[]).includes(named)) return named as Outcome;
  return r?.isError ? "error" : "ok";
}
