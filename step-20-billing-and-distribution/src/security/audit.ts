// Step 16, instruction 6 (SECURITY.md R11): the audit log, one row per call
// (db/migrations/0017_audit_log.sql).
//
// What a row holds, and what it never holds:
//   who        the user ID from the verified token (or a service identity),
//              and the AI app's client ID. Never a name or an email.
//   what       the tool or method, and a SHA-256 digest of its arguments
//              (without any confirmation token). Never the values.
//   when/how   the time, the outcome and how long it took.
//
// The row is written after the answer has gone back (waitUntil), so nobody
// waits for it, and a failed write is logged but never fails the call: the
// audit must not become a way to break the server. It is written as the
// call's own company through forTenant, so row-level security holds and a
// dedicated company's rows stay in its own database.

import { waitUntil } from "cloudflare:workers";
import { forTenant } from "../db/tenant";
import type { TenantContext } from "../tenant/context";
import { argumentsDigest } from "./confirm";
import { errorForLog } from "./log";
import type { Outcome } from "./outcome";

export const INSERT_AUDIT_SQL = `
INSERT INTO audit_log (org_id, actor, client_id, action, outcome, duration_ms, arguments_digest, at)
VALUES ($1, $2, $3, $4, $5, $6, $7, to_timestamp($8::float8 / 1000))`;

export interface AuditEntry {
  action: string; // the tool or method name
  outcome: Outcome;
  durationMs: number;
  // When the call began (ms). The row is written later, after the answer,
  // so the database's own now() would be the time of writing, not of acting.
  startedAt: number;
  args?: Record<string, unknown>; // digested, never stored
}

export function recordAudit(ctx: TenantContext, entry: AuditEntry): void {
  waitUntil(writeAudit(ctx, entry));
}

// Exported for tests, which await it instead of waiting for waitUntil.
export async function writeAudit(ctx: TenantContext, entry: AuditEntry): Promise<void> {
  try {
    // The fallback's confirmation token is a sealed credential: left out.
    const { confirmation: _token, ...args } = entry.args ?? {};
    const digest = entry.args === undefined ? null : await argumentsDigest(args);
    await forTenant(
      ctx,
      (db) =>
        db.query(INSERT_AUDIT_SQL, [
          ctx.orgId,
          ctx.userId,
          ctx.clientId.slice(0, 300),
          entry.action,
          entry.outcome,
          Math.max(0, Math.round(entry.durationMs)),
          digest,
          entry.startedAt,
        ]),
      { write: true },
    );
  } catch (error) {
    console.error({ event: "audit.write_failed", orgId: ctx.orgId, action: entry.action, ...errorForLog(error) });
  }
}
