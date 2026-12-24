// Step 17: our own spans, inside Cloudflare's traces.
//
// Cloudflare already traces what it can see (fetch, D1, KV, Durable Object
// calls). It can't see that a tool is running, or what we say to Neon through
// the pg driver. withSpan adds those: a span nests under whichever one is
// active, and the log lines written inside it are attached to it.
//
// What an attribute may hold: IDs, names of our own things, counts and codes.
// Never a customer's name, an email, an argument's value, SQL text or an
// error's message, for the reason in src/security/log.ts: traces are kept and
// read by more people than the database.

import { tracing } from "cloudflare:workers";
import { errorForLog } from "../security/log";

export type SpanAttributes = Record<string, string | number | boolean | undefined>;
export type ActiveSpan = Pick<Span, "setAttributes">;

export function withSpan<T>(name: string, attributes: SpanAttributes, work: (span: ActiveSpan) => Promise<T>): Promise<T> {
  return tracing.enterSpan(name, async (span) => {
    span.setAttributes(attributes);
    try {
      return await work(span);
    } catch (error) {
      // Named, not recorded with recordException: that keeps the message and
      // the stack, and a Postgres message can quote a customer's email.
      const { error: type, code } = errorForLog(error);
      span.setAttributes({ "error.type": type, "error.code": code });
      span.setStatus({ code: "error" });
      throw error;
    }
  });
}
