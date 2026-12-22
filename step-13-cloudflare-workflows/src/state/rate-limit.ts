// The per-user rate limit on write tools (step 11): at most WRITE_LIMIT calls
// a minute, counted exactly in the caller's UserState Durable Object.
//
// Every write tool starts with:
//
//   const limited = await checkWriteLimit(ctx);
//   if (limited) return limited;
//
// before it checks anything else or touches any data, so a refused call
// changes nothing. Read tools aren't limited.
//
// The count is per user in one company (the object's name comes from the
// verified token), so one user's script can't use up a colleague's limit,
// and the same person's calls in two companies are counted separately.

import type { CallToolResult } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant/context";
import { userState } from "./user-state-client";
import { WRITE_LIMIT, WRITE_WINDOW_MS } from "./user-state";

// null when the call may go ahead; otherwise the result the tool returns as is.
export async function checkWriteLimit(ctx: Pick<TenantContext, "orgId" | "userId">): Promise<CallToolResult | null> {
  const token = await userState(ctx).takeWriteToken();
  if (token.ok) return null;
  return rateLimitedResult(token.retryAfterSeconds);
}

// A recoverable error, written for the model: what happened, that nothing
// changed, and exactly when to try again. structuredContent lets a client or
// widget read the wait without parsing the text.
export function rateLimitedResult(retryAfterSeconds: number): CallToolResult {
  const window = WRITE_WINDOW_MS / 1000;
  return {
    isError: true,
    content: [
      {
        type: "text",
        text:
          `Rate limit reached: at most ${WRITE_LIMIT} changes per user every ${window} seconds. Nothing was saved. ` +
          `Try again in ${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"}. ` +
          "Tell the user before retrying, and don't retry in a loop.",
      },
    ],
    structuredContent: { error: "rate_limited", retry_after_seconds: retryAfterSeconds, limit: WRITE_LIMIT, window_seconds: window },
  };
}
