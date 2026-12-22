// The per-user rate limit on write tools (step 11): at most WRITE_LIMIT calls
// a minute, counted exactly in the caller's UserState Durable Object.
//
// Every write tool starts with:
//
//   const limited = await checkWriteLimit(ctx);
//   if (limited) return limited;
//
// before it checks anything else or touches any data, so a refused call
// changes nothing. Step 16: reads and searches by meaning have their own
// limits (READ_LIMIT, SEARCH_LIMIT), applied to every tool by
// src/security/instrument.ts and to the Tasks and Events methods by their
// handlers.
//
// The count is per user in one company (the object's name comes from the
// verified token), so one user's script can't use up a colleague's limit,
// and the same person's calls in two companies are counted separately.

import type { CallToolResult } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant/context";
import { userState } from "./user-state-client";
import { type LimitedKind, READ_LIMIT, SEARCH_LIMIT, WRITE_LIMIT, WRITE_WINDOW_MS } from "./user-state";
import { OUTCOME_META_KEY } from "../security/outcome";

// null when the call may go ahead; otherwise the result the tool returns as is.
export async function checkWriteLimit(ctx: Pick<TenantContext, "orgId" | "userId">): Promise<CallToolResult | null> {
  const token = await userState(ctx).takeWriteToken();
  if (token.ok) return null;
  return rateLimitedResult(token.retryAfterSeconds);
}

// Step 16: the same for reads and searches by meaning. Also used by the
// Tasks and Events methods (they throw instead of returning a result).
export async function checkLimit(ctx: Pick<TenantContext, "orgId" | "userId">, kind: LimitedKind): Promise<CallToolResult | null> {
  const token = await userState(ctx).takeToken(kind);
  if (token.ok) return null;
  return rateLimitedResult(token.retryAfterSeconds, kind);
}

const WHAT: Record<"write" | LimitedKind, { limit: number; calls: string; nothing: string }> = {
  write: { limit: WRITE_LIMIT, calls: "changes", nothing: "Nothing was saved." },
  read: { limit: READ_LIMIT, calls: "reads", nothing: "Nothing was read." },
  search: { limit: SEARCH_LIMIT, calls: "searches by meaning", nothing: "Nothing was searched." },
};

// A recoverable error, written for the model: what happened, that nothing
// changed, and exactly when to try again. structuredContent lets a client or
// widget read the wait without parsing the text.
export function rateLimitedResult(retryAfterSeconds: number, kind: "write" | LimitedKind = "write"): CallToolResult {
  const window = WRITE_WINDOW_MS / 1000;
  const { limit, calls, nothing } = WHAT[kind];
  return {
    isError: true,
    content: [
      {
        type: "text",
        text:
          `Rate limit reached: at most ${limit} ${calls} per user every ${window} seconds. ${nothing} ` +
          `Try again in ${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"}. ` +
          "Tell the user before retrying, and don't retry in a loop.",
      },
    ],
    structuredContent: { error: "rate_limited", retry_after_seconds: retryAfterSeconds, limit, window_seconds: window },
    // For the audit log (src/security/audit.ts).
    _meta: { [OUTCOME_META_KEY]: "rate_limited" },
  };
}
