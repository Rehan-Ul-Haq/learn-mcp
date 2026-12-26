// Step 16 (SECURITY.md R2 and R7): the person, not the model, approves every
// destructive or irreversible action.
//
// A tool that changes something that can't easily be undone calls
// confirmAction() before it acts. The person must type a word or value (the
// member's email, PUBLISH, IMPORT, ...) that the message names, so a model
// steered by injected text (R1) can't approve on their behalf through a form.
//
// Two ways to ask, chosen by what the client says it supports:
//
//   1. Elicitation (MCP 2026-07-28, multi round-trip requests). The first call
//      answers input_required with a form-mode elicitation and a sealed
//      requestState. The client shows the form, then retries the same call
//      with the answer (params.inputResponses) and the state
//      (params.requestState). The server holds nothing between the two calls:
//      everything it needs comes back in the retry, sealed.
//   2. Two calls, for clients without elicitation. The first call does
//      nothing and answers with a summary and a sealed confirmation token;
//      the second call must repeat the same arguments plus that token. The
//      model relays it, so this is weaker than a form: the host's own
//      approval prompt for a destructiveHint tool is the human check there.
//
// The seal. createRequestStateCodec (MCP SDK v2) signs the state with
// HMAC-SHA256 under REQUEST_STATE_KEY, a Worker secret (at least 32 bytes),
// adds an expiry, and checks both in constant time. It binds ONLY what our
// bind function returns, so bindingFor() below is the whole binding:
//
//   stockroom.confirm.v1 \n <company ID> \n <user ID> \n <tool name> \n sha256(<the tool's arguments>)
//
// A state or token minted for one company, user, tool or set of arguments is
// refused for any other ('bind'), an edited one fails the MAC ('mac'), and an
// old one fails the expiry ('expired'). The codec signs but doesn't encrypt,
// so the payload holds no secret: only a random ID that makes each
// confirmation single use (recorded in the user's UserState object) and the
// mode it was issued for.
//
// Never a password, token or payment detail in a form: the only field is the
// typed confirmation text (CONFIRM_FORM), and anything sensitive would use
// URL mode instead (the 2026-07-28 elicitation spec's MUST).

import { env } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY,
  type CallToolResult,
  createRequestStateCodec,
  type InputRequiredResult,
  inputRequired,
  inputResponse,
  type RequestStateCodec,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { userState } from "../state/user-state-client";
import type { TenantContext } from "../tenant/context";
import { withOutcome } from "./outcome";

// How long a confirmation stays valid: long enough to read and type, short
// enough that an old one is useless.
export const CONFIRMATION_TTL_SECONDS = 5 * 60;

// The extra argument every confirmed tool accepts, for the two-call fallback.
export const confirmationArgument = z
  .string()
  .min(1)
  .max(2048)
  .optional()
  .describe(
    "Leave this out. Only if a previous call to this tool answered 'Confirmation needed' with a confirmation token, and the " +
      "user agreed, call again with exactly the same arguments plus that token here.",
  );

// The one field the form asks for. Nothing else is ever asked in a form.
export const CONFIRM_FORM = z.object({
  typed: z.string().max(320).describe("Type the confirmation text shown in the message."),
});

// The sentence each confirmed tool adds to its description, so the model
// knows what the two answers mean.
export const CONFIRMATION_NOTE =
  "The user must confirm before anything changes: the server asks them in a form (they type the value it names), or, if " +
  "this app can't show forms, the result says 'Confirmation needed' with a token: show the user what will happen, and " +
  "only if they agree call again with the same arguments and that token as `confirmation`.";

// What a confirmed tool asks.
export interface ConfirmationRequest {
  // The tool's name, as registered.
  tool: string;
  // The tool's arguments as validated, WITHOUT `confirmation`: what is bound.
  args: Record<string, unknown>;
  // Exactly what will happen, in a sentence or two the person can judge.
  action: string;
  // What the person must type to confirm: a value from the request (an
  // email, a document ID) or a fixed word (PUBLISH, IMPORT, ...).
  typeThis: string;
}

export type Confirmation = { confirmed: true } | { confirmed: false; result: CallToolResult | InputRequiredResult };

// What the sealed payload holds. Readable by the client, so nothing secret.
interface ConfirmationState {
  v: 1;
  // A random ID, recorded when used, so a confirmation works once.
  id: string;
  // "form" for an elicitation's requestState, "token" for the fallback's
  // token, "link" for a URL-mode one: none can be used as another.
  mode: "form" | "token" | "link";
}

// Asks for, or checks, the person's confirmation of one tool call.
// `token` is the call's `confirmation` argument (the fallback), if any.
export async function confirmAction(
  tenant: TenantContext,
  request: ConfirmationRequest,
  call: ServerContext,
  token: string | undefined,
): Promise<Confirmation> {
  const codec = await codecFor(tenant, request);
  if (codec === null) {
    return refused("Confirmations aren't set up on this server (its REQUEST_STATE_KEY secret is missing), so nothing was changed.");
  }
  const formsSupported = supportsForms(call);
  const state = call.mcpReq.requestState?.();

  // 1. The fallback's second call: the token must be ours, for this exact call.
  if (token !== undefined) {
    if (formsSupported) {
      return refused("This app can show forms, so a confirmation token isn't accepted: call again without `confirmation` and the user will be asked.");
    }
    logAnswer(request.tool, "token");
    return redeem(codec, call, token, "token", tenant);
  }

  // 2. The retry after a form: it must carry our sealed state back.
  if (typeof state === "string") {
    const opened = await open(codec, call, state, "form");
    if (!opened.ok) return refused(opened.message);
    const answer = inputResponse(call.mcpReq.inputResponses, "confirm");
    // Which answer the app sent back, so a form that closed on its own (a
    // timeout, the chat moving on) can be told apart from a person's click.
    logAnswer(request.tool, answer.kind === "elicit" ? answer.action : "missing");
    if (answer.kind !== "elicit") return askWithForm(codec, call, request, "The form wasn't answered.");
    if (answer.action !== "accept") {
      // The person (or their app) didn't go ahead: a refusal, not a
      // confirmation still to come.
      return declined(`The confirmation was ${answer.action === "decline" ? "declined" : "cancelled"}, so nothing was changed. Ask the user before trying again.`);
    }
    const typed = CONFIRM_FORM.safeParse(answer.content ?? {});
    if (!typed.success || !matches(typed.data.typed, request.typeThis)) {
      // A mistyped value asks again, with a fresh state, rather than failing.
      return askWithForm(codec, call, request, `What was typed didn't match "${request.typeThis}".`);
    }
    return use(tenant, opened.payload);
  }
  if (call.mcpReq.inputResponses && Object.keys(call.mcpReq.inputResponses).length > 0) {
    // Answers with no state: we can't tell what they confirm, so refuse.
    return refused("This confirmation came back without its requestState, so it can't be trusted. Nothing was changed; call the tool again to be asked again.");
  }

  // 3. The first call: ask.
  return formsSupported ? askWithForm(codec, call, request) : askForToken(codec, call, request);
}

// ---- Step 20: sending the person to a page -----------------------------------
//
// URL-mode elicitation: the app shows the address and opens it in the browser
// if the person agrees. It is how a payment starts, because the spec forbids
// asking for payment details in a form. An "accept" means only that the person
// opened the page, NOT that they did anything there, so the caller must check
// for itself (for a payment: what Stripe's webhook has told us).
//
// The same seal as above, with a longer life: paying takes longer than typing
// a word.
export const LINK_TTL_SECONDS = 60 * 60;

export type LinkAnswer =
  | { status: "unsupported" } // this app can't open links: give the person the address
  | { status: "answered"; opened: boolean }
  | { status: "result"; result: CallToolResult | InputRequiredResult }; // asked, or refused: return it as is

export async function askWithLink(
  tenant: TenantContext,
  request: { tool: string; args: Record<string, unknown>; message: string; link: () => Promise<string> },
  call: ServerContext,
): Promise<LinkAnswer> {
  const elicitation = elicitationOf(call);
  if (elicitation?.url === undefined) return { status: "unsupported" };
  const codec = await codecFor(tenant, { tool: request.tool, args: request.args }, LINK_TTL_SECONDS);
  if (codec === null) return { status: "unsupported" };

  const state = call.mcpReq.requestState?.();
  if (typeof state === "string") {
    const opened = await open(codec, call, state, "link");
    if (!opened.ok) return { status: "result", result: withOutcome({ isError: true, content: [{ type: "text", text: opened.message }] }, "refused") };
    const answer = inputResponse(call.mcpReq.inputResponses, "open");
    logAnswer(request.tool, answer.kind === "elicit" ? answer.action : "missing");
    return { status: "answered", opened: answer.kind === "elicit" && answer.action === "accept" };
  }
  const requestState = await codec.mint({ v: 1, id: crypto.randomUUID(), mode: "link" }, call);
  const url = await request.link();
  return {
    status: "result",
    result: inputRequired({ inputRequests: { open: inputRequired.elicitUrl({ message: request.message, url }) }, requestState }),
  };
}

// ---- The binding: exactly what a confirmation is tied to -------------------

type Bound = Pick<ConfirmationRequest, "tool" | "args">;

async function bindingFor(tenant: TenantContext, request: Bound): Promise<string> {
  return ["stockroom.confirm.v1", tenant.orgId, tenant.userId, request.tool, await argumentsDigest(request.args)].join("\n");
}

// SHA-256 of the arguments as canonical JSON (keys sorted at every level),
// so the same arguments in any order give the same digest, and any change
// gives another.
export async function argumentsDigest(args: Record<string, unknown>): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(args));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

// One codec per confirmation, so its bind function can close over this call's
// company, user, tool and arguments (the SDK's bind only sees the request
// context, which doesn't carry the tool's arguments). Null if the key is
// missing or too short: confirmations then fail closed.
async function codecFor(tenant: TenantContext, request: Bound, ttlSeconds = CONFIRMATION_TTL_SECONDS): Promise<RequestStateCodec<ConfirmationState> | null> {
  const key = env.REQUEST_STATE_KEY;
  if (typeof key !== "string" || new TextEncoder().encode(key).length < 32) return null;
  const binding = await bindingFor(tenant, request);
  return createRequestStateCodec<ConfirmationState>({ key, ttlSeconds, bind: () => binding });
}

// ---- Asking ----------------------------------------------------------------

async function askWithForm(
  codec: RequestStateCodec<ConfirmationState>,
  call: ServerContext,
  request: ConfirmationRequest,
  problem?: string,
): Promise<Confirmation> {
  const requestState = await codec.mint({ v: 1, id: crypto.randomUUID(), mode: "form" }, call);
  const message =
    `${problem ? `${problem} ` : ""}${request.action} To confirm, type ${request.typeThis} below. ` +
    "Decline or cancel and nothing changes.";
  return {
    confirmed: false,
    result: inputRequired({
      inputRequests: { confirm: inputRequired.elicit({ message, requestedSchema: CONFIRM_FORM }) },
      requestState,
    }),
  };
}

async function askForToken(
  codec: RequestStateCodec<ConfirmationState>,
  call: ServerContext,
  request: ConfirmationRequest,
): Promise<Confirmation> {
  const token = await codec.mint({ v: 1, id: crypto.randomUUID(), mode: "token" }, call);
  const minutes = CONFIRMATION_TTL_SECONDS / 60;
  return notConfirmed(
    `Confirmation needed, nothing has changed yet. ${request.action} Show this to the user and ask them to confirm by ` +
      `typing ${request.typeThis}. Only if they do, call ${request.tool} again with exactly the same arguments plus ` +
      `"confirmation": "${token}". The token works once, for this exact request, for ${minutes} minutes.`,
  );
}

// ---- Checking --------------------------------------------------------------

type Opened = { ok: true; payload: ConfirmationState } | { ok: false; message: string };

async function open(
  codec: RequestStateCodec<ConfirmationState>,
  call: ServerContext,
  sealed: string,
  mode: ConfirmationState["mode"],
): Promise<Opened> {
  let payload: ConfirmationState;
  try {
    payload = await codec.verify(sealed, call);
  } catch (error) {
    // The codec's reason is a fixed code ('malformed', 'mac', 'expired',
    // 'bind'), never data, so it is safe to show.
    const reason = error instanceof Error ? error.message : "malformed";
    return { ok: false, message: `${REFUSAL[reason] ?? REFUSAL.malformed} Nothing was changed; call the tool again to be asked again.` };
  }
  if (payload.v !== 1 || payload.mode !== mode || typeof payload.id !== "string") {
    return { ok: false, message: `${REFUSAL.malformed} Nothing was changed; call the tool again to be asked again.` };
  }
  return { ok: true, payload };
}

const REFUSAL: Record<string, string> = {
  malformed: "This confirmation isn't one this server issued.",
  mac: "This confirmation was changed after it was issued.",
  expired: "This confirmation has expired.",
  bind: "This confirmation was issued for a different request: another person, company, tool or set of arguments.",
};

async function redeem(
  codec: RequestStateCodec<ConfirmationState>,
  call: ServerContext,
  sealed: string,
  mode: ConfirmationState["mode"],
  tenant: TenantContext,
): Promise<Confirmation> {
  const opened = await open(codec, call, sealed, mode);
  if (!opened.ok) return refused(opened.message);
  return use(tenant, opened.payload);
}

// Single use: the user's own Durable Object records the confirmation's ID
// (until it would have expired anyway); a second use is refused.
async function use(tenant: TenantContext, payload: ConfirmationState): Promise<Confirmation> {
  const first = await userState(tenant).redeemConfirmation(payload.id, Date.now() + CONFIRMATION_TTL_SECONDS * 1000);
  if (!first) return refused("This confirmation has already been used. Nothing was changed; call the tool again to be asked again.");
  return { confirmed: true };
}

// ---- Helpers ---------------------------------------------------------------

// Form-mode elicitation, as the client declares it in this request's
// envelope (2026-07-28). `elicitation: {}` means form mode too, for older
// clients. A client on an earlier protocol sends no envelope: two calls.
function supportsForms(call: ServerContext): boolean {
  const elicitation = elicitationOf(call);
  return elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined);
}

function elicitationOf(call: ServerContext): { form?: object; url?: object } | undefined {
  // The SDK types the envelope as an open object, so it is read as one here.
  const envelope = call.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: { form?: object; url?: object } | null } | undefined;
  return capabilities?.elicitation ?? undefined;
}

// One plain word per answer, and the tool: never what was typed, never the
// state or token (src/security/log.ts has why logs stay this small).
function logAnswer(tool: string, answer: "accept" | "decline" | "cancel" | "missing" | "token"): void {
  console.log({ event: "confirm.answered", tool, answer });
}

// Case and surrounding spaces don't matter; everything else must match.
function matches(typed: string, expected: string): boolean {
  return typed.trim().toLowerCase() === expected.trim().toLowerCase();
}

function refused(text: string): Confirmation {
  return { confirmed: false, result: withOutcome({ isError: true, content: [{ type: "text", text }] }, "refused") };
}

// Not an error the model should retry on its own: the person said no, or
// hasn't been asked yet. isError keeps the tool's output schema from
// applying to a result that has no output.
// The person declined or cancelled the form: recorded as refused.
function declined(text: string): Confirmation {
  return { confirmed: false, result: withOutcome({ isError: true, content: [{ type: "text", text }] }, "refused") };
}

function notConfirmed(text: string): Confirmation {
  return { confirmed: false, result: withOutcome({ isError: true, content: [{ type: "text", text }] }, "confirmation_needed") };
}
