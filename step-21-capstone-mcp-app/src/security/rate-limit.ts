// How often one person may call the server, with Cloudflare's Rate Limiting
// binding (cloudflare.config.ts). src/security/instrument.ts checks it before
// every tool, so no tool has to remember to.
//
// The binding counts in each Cloudflare location and updates in the background,
// so the limit is approximate: a burst can pass a few calls more. That is fine
// for its one job, stopping a runaway script or a model in a loop. Nothing about
// stock, money or approval depends on it; those rules are in the database.
//
// The count is per user in one company (the name comes from the verified
// token), so one user's script can't use up a colleague's calls.

import { env } from "cloudflare:workers";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant/context";
import { tenantUserName } from "../tenant/names";
import { withOutcome } from "./outcome";

// Calls a minute. The binding enforces the numbers in cloudflare.config.ts;
// these are for the messages. test/config.test.ts checks that they match.
export const READ_LIMIT = 120;
export const WRITE_LIMIT = 20;

export type LimitedKind = "read" | "write";

// null when the call may go ahead; otherwise the result to return as it is.
export async function checkLimit(ctx: Pick<TenantContext, "orgId" | "userId">, kind: LimitedKind): Promise<CallToolResult | null> {
  const limiter = kind === "write" ? env.WRITE_LIMITER : env.READ_LIMITER;
  const { success } = await limiter.limit({ key: tenantUserName(ctx) });
  return success ? null : rateLimitedResult(kind);
}

export function rateLimitedResult(kind: LimitedKind): CallToolResult {
  const text =
    kind === "write"
      ? `Rate limit reached: at most ${WRITE_LIMIT} changes per user a minute. Nothing was changed. Wait a minute, then try again.`
      : `Rate limit reached: at most ${READ_LIMIT} reads per user a minute. Nothing was read. Wait a minute, then try again.`;
  return withOutcome({ isError: true, content: [{ type: "text", text }] }, "rate_limited");
}
