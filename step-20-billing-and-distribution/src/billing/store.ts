// The billing records in Neon (db/migrations/0018_billing.sql).
//
// They are in the SHARED database for every company, also one whose sales data
// has a database of its own: which plan a customer pays for is Stockroom's
// record, not the customer's data. Everything goes through forTenant, so
// row-level security holds here as everywhere.

import type { DbClient } from "../db/client";
import { SHARED_DATABASE } from "../db/databases";
import { forTenant, type TenantOptions } from "../db/tenant";
import type { Plan } from "./plans";

export interface CompanyPlan {
  planId: string;
  status: string | null;
  customerId: string | null;
  subscriptionId: string | null;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date | null;
  version: number;
  lastEventAt: Date | null;
}

export interface Checkout {
  checkoutId: string;
  planId: string;
  sessionId: string | null;
  createdAt: Date;
  expiresAt: Date;
}

// What a company with no row has.
export const FREE: CompanyPlan = {
  planId: "free",
  status: null,
  customerId: null,
  subscriptionId: null,
  cancelAtPeriodEnd: false,
  currentPeriodEnd: null,
  version: 0,
  lastEventAt: null,
};

export function forBilling<T>(orgId: string, work: (db: DbClient) => Promise<T>, options?: TenantOptions): Promise<T> {
  return forTenant({ orgId, database: SHARED_DATABASE }, work, options);
}

const PLANS_SQL = `
SELECT plan_id AS id, rank, name, price_cents AS "priceCents", tool_calls AS "toolCalls", report_months AS "reportMonths",
       import_rows AS "importRows", stripe_product_id AS "productId"
  FROM plans
 ORDER BY rank`;

export async function listPlans(db: DbClient): Promise<Plan[]> {
  return (await db.query<Plan>(PLANS_SQL)).rows;
}

const COMPANY_PLAN_COLUMNS = `
plan_id AS "planId", status, stripe_customer_id AS "customerId", stripe_subscription_id AS "subscriptionId",
cancel_at_period_end AS "cancelAtPeriodEnd", current_period_end AS "currentPeriodEnd", version, last_event_at AS "lastEventAt"`;
const COMPANY_PLAN_SQL = `SELECT ${COMPANY_PLAN_COLUMNS} FROM company_plans WHERE org_id = $1`;

export async function companyPlan(db: DbClient, orgId: string): Promise<CompanyPlan> {
  return (await db.query<CompanyPlan>(COMPANY_PLAN_SQL, [orgId])).rows[0] ?? FREE;
}

const ENSURE_ROW_SQL = `INSERT INTO company_plans (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING`;
const LOCK_PLAN_SQL = `SELECT ${COMPANY_PLAN_COLUMNS} FROM company_plans WHERE org_id = $1 FOR UPDATE`;

// The company's plan, locked until this transaction ends. Everything that
// starts a checkout or changes a plan takes it first, so for one company they
// happen one after the other.
export async function lockCompanyPlan(db: DbClient, orgId: string): Promise<CompanyPlan> {
  await db.query(ENSURE_ROW_SQL, [orgId]);
  return (await db.query<CompanyPlan>(LOCK_PLAN_SQL, [orgId])).rows[0];
}

const SET_PLAN_SQL = `
UPDATE company_plans
   SET plan_id = $2, status = $3, stripe_customer_id = $4, stripe_subscription_id = $5, cancel_at_period_end = $6,
       current_period_end = $7, last_event_at = $8, version = version + 1, updated_at = now()
 WHERE org_id = $1`;

export async function setCompanyPlan(db: DbClient, orgId: string, plan: Omit<CompanyPlan, "version">): Promise<void> {
  await db.query(SET_PLAN_SQL, [
    orgId,
    plan.planId,
    plan.status,
    plan.customerId,
    plan.subscriptionId,
    plan.cancelAtPeriodEnd,
    plan.currentPeriodEnd,
    plan.lastEventAt,
  ]);
}

// ---- Checkouts --------------------------------------------------------------

const OPEN_CHECKOUT_SQL = `
SELECT checkout_id::text AS "checkoutId", plan_id AS "planId", session_id AS "sessionId", created_at AS "createdAt", expires_at AS "expiresAt"
  FROM checkout_sessions
 WHERE org_id = $1 AND status IN ('starting', 'open')`;

export async function openCheckout(db: DbClient, orgId: string): Promise<Checkout | null> {
  return (await db.query<Checkout>(OPEN_CHECKOUT_SQL, [orgId])).rows[0] ?? null;
}

const NEW_CHECKOUT_SQL = `
INSERT INTO checkout_sessions (org_id, user_id, plan_id, expires_at)
VALUES ($1, $2, $3, now() + make_interval(mins => $4))
RETURNING checkout_id::text AS "checkoutId", plan_id AS "planId", session_id AS "sessionId", created_at AS "createdAt", expires_at AS "expiresAt"`;

export async function newCheckout(db: DbClient, orgId: string, userId: string, planId: string, minutes: number): Promise<Checkout> {
  return (await db.query<Checkout>(NEW_CHECKOUT_SQL, [orgId, userId, planId, minutes])).rows[0];
}

// Only while it has none: a session, once recorded, is never replaced.
const RECORD_SESSION_SQL = `
UPDATE checkout_sessions SET session_id = $3, status = 'open'
 WHERE org_id = $1 AND checkout_id = $2 AND status = 'starting'`;

export async function recordSession(db: DbClient, orgId: string, checkoutId: string, sessionId: string): Promise<void> {
  await db.query(RECORD_SESSION_SQL, [orgId, checkoutId, sessionId]);
}

// Step 20, instruction 4: an admin asked in the chat to upgrade. The row ties
// the link they get to them (db/migrations/0019).
const NEW_REQUEST_SQL = `
INSERT INTO checkout_sessions (org_id, user_id, plan_id, status, expires_at)
VALUES ($1, $2, $3, 'requested', now() + interval '1 hour')
RETURNING checkout_id::text AS id`;

export async function newUpgradeRequest(db: DbClient, orgId: string, userId: string, planId: string): Promise<string> {
  return (await db.query<{ id: string }>(NEW_REQUEST_SQL, [orgId, userId, planId])).rows[0].id;
}

const UPGRADE_REQUEST_SQL = `
SELECT plan_id AS "planId"
  FROM checkout_sessions
 WHERE org_id = $1 AND checkout_id = $2::uuid AND user_id = $3 AND status = 'requested' AND expires_at > now()`;

// The plan asked for, only for the person who asked and only for an hour.
export async function upgradeRequest(db: DbClient, orgId: string, requestId: string, userId: string): Promise<string | null> {
  return (await db.query<{ planId: string }>(UPGRADE_REQUEST_SQL, [orgId, requestId, userId])).rows[0]?.planId ?? null;
}

const CLOSE_CHECKOUT_SQL = `
UPDATE checkout_sessions SET status = 'expired'
 WHERE org_id = $1 AND checkout_id = $2 AND status IN ('starting', 'open')`;

export async function closeCheckout(db: DbClient, orgId: string, checkoutId: string): Promise<void> {
  await db.query(CLOSE_CHECKOUT_SQL, [orgId, checkoutId]);
}

const END_SESSION_SQL = `
UPDATE checkout_sessions SET status = $3
 WHERE org_id = $1 AND session_id = $2 AND status <> 'completed'`;

export async function endSession(db: DbClient, orgId: string, sessionId: string, status: "completed" | "expired"): Promise<void> {
  await db.query(END_SESSION_SQL, [orgId, sessionId, status]);
}

// ---- Stripe's events --------------------------------------------------------

export type EventOutcome = "applied" | "unchanged" | "older" | "other_subscription";

const SEEN_SQL = `SELECT 1 FROM stripe_events WHERE org_id = $1 AND event_id = $2`;

export async function eventSeen(db: DbClient, orgId: string, eventId: string): Promise<boolean> {
  return (await db.query(SEEN_SQL, [orgId, eventId])).rows.length > 0;
}

const RECORD_EVENT_SQL = `
INSERT INTO stripe_events (org_id, event_id, type, created_at, outcome, plan_id)
VALUES ($1, $2, $3, $4, $5, $6)`;

export async function recordEvent(
  db: DbClient,
  orgId: string,
  event: { id: string; type: string; createdAt: Date },
  outcome: EventOutcome,
  planId: string,
): Promise<void> {
  await db.query(RECORD_EVENT_SQL, [orgId, event.id, event.type, event.createdAt, outcome, planId]);
}
