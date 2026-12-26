// The MCP Events extension (io.modelcontextprotocol/events, Beta), for the two
// events in src/events/definitions.ts. The methods a client uses:
//
//   events/list         the events this server offers, with their schemas
//   events/poll         the company's events after a cursor (poll delivery)
//   events/subscribe    a webhook for one event, checked and verified first
//   events/unsubscribe  removes a webhook subscription
//
// Push (events/stream) isn't offered yet; events/list says so in each
// event's delivery list. The SDK has no server side for this extension, so
// the methods are registered by hand, like the Tasks extension (step 14), and
// the Mcp-Name header is checked in src/index.ts (checkEventsNameHeader).
//
// Who sees what: the company comes only from the verified token, and every
// read goes through forTenant, so row-level security keeps it to that
// company. Every member may hear both events. A webhook subscription belongs
// to the user who made it (their UserState object), and the queue consumer
// only reads the subscriptions of the company's current members.
//
// Receiving an event is not permission to act: a client that wants to do
// something about an order still calls a tool, and the tool checks the
// caller's rights then.

import { type McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { userState } from "../state/user-state-client";
import type { TenantContext } from "../tenant/context";
import { describeEvent, EVENT_NAMES, EVENTS, type EventName } from "./definitions";
import { EVENTS_AFTER_SQL, LATEST_SEQ_SQL, type OutboxRow, toOccurrence } from "./outbox";
import { checkWebhookUrl, verifyWebhookReceiver, WEBHOOK_SECRET } from "./webhook";
import { errorForLog } from "../security/log";
import { guardMethod } from "../security/methods";

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

// Poll: how long a client should wait before asking again, and how much one answer holds.
export const NEXT_POLL_MS = 30_000;
export const MAX_EVENTS = 100;
const DEFAULT_EVENTS = 50;
// How far back a poll can reach: the outbox keeps 30 days (src/events/relay.ts).
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// Webhook subscriptions: 1 hour unless the client asks otherwise, 1 minute to
// 24 hours. Never "no expiry": a subscription nobody refreshes must end, or a
// client that went away would keep getting POSTs.
const DEFAULT_TTL_MS = 60 * 60 * 1000;
const MIN_TTL_MS = 60 * 1000;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;

// A cursor is the event's position (seq) in the company's outbox, as text.
// Only digits: anything else is refused before it reaches SQL.
const cursorSchema = z.string().regex(/^\d{1,18}$/);
const argumentsSchema = z.record(z.string(), z.unknown()).optional();

const pollParams = z.looseObject({
  name: z.string().max(100),
  arguments: argumentsSchema,
  cursor: cursorSchema.nullable().optional(),
  maxAgeMs: z.number().int().positive().optional(),
  maxEvents: z.number().int().min(1).max(MAX_EVENTS).optional(),
});

const subscribeParams = z.looseObject({
  name: z.string().max(100),
  arguments: argumentsSchema,
  delivery: z.looseObject({
    mode: z.string().max(20),
    url: z.string().max(2048).optional(),
    secret: z.string().max(200).optional(),
  }),
  cursor: cursorSchema.nullable().optional(),
  maxAgeMs: z.number().int().positive().optional(),
  ttlMs: z.number().int().positive().nullable().optional(),
});

const unsubscribeParams = z.looseObject({
  name: z.string().max(100),
  arguments: argumentsSchema,
  delivery: z.looseObject({ url: z.string().max(2048) }),
});

export function attachEvents(server: McpServer, ctx: TenantContext): void {
  const low = server.server;

  low.setRequestHandler("events/list", { params: z.looseObject({}).optional() }, guardMethod(ctx, "events/list", "read", false, async () => {
    // Logged so we can see which clients really use the extension.
    console.log({ event: "events.listed", orgId: ctx.orgId, userId: ctx.userId, clientId: ctx.clientId });
    return { resultType: "complete", events: EVENT_NAMES.map((name) => describeEvent(EVENTS[name])) };
  }));

  low.setRequestHandler("events/poll", { params: pollParams }, guardMethod(ctx, "events/poll", "read", false, async (params) => {
    const name = eventName(params.name);
    checkArguments(name, params.arguments);
    const limit = params.maxEvents ?? DEFAULT_EVENTS;
    const maxAgeMs = Math.min(params.maxAgeMs ?? MAX_AGE_MS, MAX_AGE_MS);

    return forTenant(ctx, async (db) => {
      // No cursor: start from now. Nothing from before is replayed.
      if (params.cursor === null || params.cursor === undefined) {
        const latest = (await db.query<{ seq: string }>(LATEST_SEQ_SQL, [ctx.orgId])).rows[0].seq;
        return { resultType: "complete", events: [], cursor: latest, truncated: false, hasMore: false, nextPollMs: NEXT_POLL_MS };
      }
      // One more than asked, to know whether there are more.
      const rows = (await db.query<OutboxRow>(EVENTS_AFTER_SQL, [ctx.orgId, name, params.cursor, maxAgeMs, limit + 1])).rows;
      const page = rows.slice(0, limit);
      return {
        resultType: "complete",
        events: page.map(toOccurrence),
        // Where to carry on from: the last event given, or the same place.
        cursor: page.at(-1)?.seq ?? params.cursor,
        truncated: false,
        hasMore: rows.length > limit,
        nextPollMs: NEXT_POLL_MS,
      };
    });
  }));

  low.setRequestHandler("events/subscribe", { params: subscribeParams }, guardMethod(ctx, "events/subscribe", "write", true, async (params) => {
    // Every attempt is logged, with the callback's host only (never its path,
    // which may carry a token, and never the secret), so a client whose
    // subscription fails can be told why.
    const attempt = {
      orgId: ctx.orgId,
      userId: ctx.userId,
      clientId: ctx.clientId,
      name: String(params.name).slice(0, 100),
      mode: params.delivery.mode,
      host: hostOf(params.delivery.url),
      ttlMs: params.ttlMs,
    };
    console.log({ event: "events.subscribe_attempt", ...attempt });
    try {
      return await subscribe(params);
    } catch (error) {
      // A ProtocolError here is one of our own refusals (a URL rule, a weak
      // secret, the admin rule), written by this server, never quoting a
      // third party, so its text is logged to tell a client why. Anything
      // else is logged by name and code only (src/security/log.ts).
      const why = error instanceof ProtocolError ? { reason: ourRefusal(error) } : errorForLog(error);
      console.warn({ event: "events.subscribe_refused", ...attempt, ...why });
      throw error;
    }
  }));

  const subscribe = async (params: z.infer<typeof subscribeParams>) => {
    // Step 16 (SECURITY.md R3): a webhook sends the company's events, with
    // customer names, to an address outside Stockroom, so only an admin may
    // set one up. index.ts has already checked the token's company:admin
    // scope; this checks the person's role, read from D1 on this request.
    // Members can still read events with events/poll or list_recent_events.
    if (ctx.role !== "admin") {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidRequest,
        "Only a company admin can subscribe a webhook, because it sends the company's events outside Stockroom. " +
          "Use events/poll (or list_recent_events) to read events instead.",
      );
    }
    const name = eventName(params.name);
    const args = checkArguments(name, params.arguments);
    if (params.delivery.mode !== "webhook") {
      throw invalid(`events/subscribe is for webhook delivery only. For "${params.delivery.mode}", use events/poll.`);
    }
    const secret = WEBHOOK_SECRET.safeParse(params.delivery.secret);
    if (!secret.success) throw invalid('delivery.secret must be "whsec_" followed by base64 of 24 to 64 random bytes.');
    // Our own check of the URL: https only, a public host, no redirects
    // (src/events/webhook.ts). It runs again before every delivery.
    const checked = await checkWebhookUrl(params.delivery.url ?? "");
    if (!checked.ok) throw invalid(`The webhook URL can't be used: ${checked.reason}.`);
    const url = checked.url.href;

    const ttlMs = params.ttlMs === undefined ? DEFAULT_TTL_MS : Math.min(Math.max(params.ttlMs ?? MAX_TTL_MS, MIN_TTL_MS), MAX_TTL_MS);
    const expiresAt = Date.now() + ttlMs;
    const id = await subscriptionId(ctx, name, url, args);
    const state = userState(ctx);

    const saved = await state.saveWebhook({ id, eventName: name, url, arguments: args, secret: secret.data, expiresAt });
    if (!saved.ok) throw invalid(saved.problem);
    if (!saved.verified) {
      // Before the first event, the receiver must show it wants them: it has
      // to echo a random challenge. Otherwise anyone could point our POSTs at
      // someone else's server.
      const verified = await verifyWebhookReceiver(url, secret.data, id);
      if (!verified.ok) {
        await state.removeWebhook(id);
        throw invalid(`The webhook receiver didn't pass verification: ${verified.reason}.`);
      }
      await state.markWebhookVerified(id);
    }

    const cursor = await forTenant(ctx, async (db) => (await db.query<{ seq: string }>(LATEST_SEQ_SQL, [ctx.orgId])).rows[0].seq);
    console.log({ event: "events.subscribed", orgId: ctx.orgId, userId: ctx.userId, name, subscriptionId: id, ttlMs });
    return { resultType: "complete", id, refreshBefore: new Date(expiresAt).toISOString(), cursor, truncated: false };
  };

  low.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, guardMethod(ctx, "events/unsubscribe", "write", true, async (params) => {
    const name = eventName(params.name);
    const args = checkArguments(name, params.arguments);
    // The same URL normalisation as subscribe, so the key matches. A URL that
    // doesn't parse can't have been subscribed: nothing to remove.
    let url: string;
    try {
      url = new URL(params.delivery.url).href;
    } catch {
      return { resultType: "complete" };
    }
    const removed = await userState(ctx).removeWebhook(await subscriptionId(ctx, name, url, args));
    console.log({ event: "events.unsubscribed", orgId: ctx.orgId, userId: ctx.userId, name, removed });
    return { resultType: "complete" };
  }));

  // Declared in server/discover. No listChanged: the two events never change at run time.
  // Twice, on purpose:
  //   - extensions["io.modelcontextprotocol/events"], the standard way (SEP-3415);
  //   - a top-level `events: {}`, which ChatGPT's MCP Events docs show
  //     (developers.openai.com/plugins/build/mcp-events, following an earlier
  //     draft of the extension). Other clients ignore a key they don't know.
  // ServerCapabilities has no `events` key, hence the cast.
  low.registerCapabilities({ extensions: { [EVENTS_EXTENSION]: {} }, events: {} } as Parameters<typeof low.registerCapabilities>[0]);
}

// ---- helpers ---------------------------------------------------------------

function eventName(name: string): EventName {
  const parsed = z.enum(EVENT_NAMES).safeParse(name);
  if (!parsed.success) throw invalid(`Unknown event "${name.slice(0, 100)}". This server offers: ${EVENT_NAMES.join(", ")}.`);
  return parsed.data;
}

// Both events take no arguments; anything else is refused. Returns the
// canonical JSON that keys a subscription.
function checkArguments(name: EventName, args: Record<string, unknown> | undefined): string {
  const parsed = EVENTS[name].input.safeParse(args ?? {});
  if (!parsed.success) throw invalid(`${name} takes no arguments.`);
  return JSON.stringify(parsed.data);
}

// A subscription's ID: a hash of whose it is and what it is (the extension's
// key: principal, URL, name, arguments). The same subscription always gets
// the same ID, so subscribing again refreshes it; two users with the same URL
// get different IDs, so a receiver can tell them apart.
async function subscriptionId(ctx: Pick<TenantContext, "orgId" | "userId">, name: string, url: string, args: string): Promise<string> {
  const key = [ctx.orgId, ctx.userId, name, url, args].join("\n");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  return `sub_${Array.from(digest.slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

// The callback URL's host, for logs. Nothing else of the URL is logged.
function hostOf(url: string | undefined): string | null {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return "(not a URL)";
  }
}

function invalid(message: string): ProtocolError {
  return new ProtocolError(ProtocolErrorCode.InvalidParams, message);
}

// The Events extension's HTTP rule: on events/poll, events/stream,
// events/subscribe and events/unsubscribe the client sets the Mcp-Name header
// to params.name, and a mismatch is refused with 400 and HeaderMismatch
// (-32020). The SDK checks Mcp-Name only for tools, prompts, resources and
// tasks, so we check these here, before the request reaches the handler.
// Returns the 400 to send, or null when the request is fine (or not ours).
const NAMED_METHODS = new Set(["events/poll", "events/stream", "events/subscribe", "events/unsubscribe"]);
export async function checkEventsNameHeader(request: Request): Promise<Response | null> {
  if (request.method !== "POST") return null;
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return null; // not JSON: the MCP handler answers that itself
  }
  const message = z.looseObject({ id: z.unknown().optional(), method: z.string(), params: z.looseObject({ name: z.unknown() }).optional() }).safeParse(body);
  if (!message.success || !NAMED_METHODS.has(message.data.method)) return null;
  const header = request.headers.get("mcp-name");
  if (header === null || header === message.data.params?.name) return null;
  return Response.json(
    {
      jsonrpc: "2.0",
      id: message.data.id ?? null,
      error: { code: -32020, message: "HeaderMismatch: the Mcp-Name header doesn't match params.name." },
    },
    { status: 400 },
  );
}

// The text of one of this server's own refusals, for the log.
function ourRefusal(error: ProtocolError): string {
  return error.message.slice(0, 300);
}
