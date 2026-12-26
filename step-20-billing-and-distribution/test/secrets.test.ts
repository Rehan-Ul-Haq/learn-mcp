/// <reference types="vite/client" />
// Step 16, instruction 6 (SECURITY.md R9 and R14): no secret in logs, errors
// or tool results.
//
// Two checks:
//   1. Static: no console call in src/ prints a raw error (String(error),
//      error.message, .stack). An error's text can quote what broke: a
//      database value, a URL with a token in it, a library's configuration.
//      Log lines use errorForLog (src/security/log.ts) instead.
//   2. Dynamic: a realistic flow through the real Worker (sign-in, read
//      tools, a confirmed invite, a form-confirmed removal, a refused webhook
//      subscription), with every console call recorded. None of the secrets
//      the flow handles may appear in a log line or a tool result.

import type { Client } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  authorize,
  Browser,
  type Connection,
  connectMemberOf,
  exchangeCode,
  jwtPayload,
  mcpClient,
  pkce,
  registerClient,
  signedQuery,
  signUp,
} from "./helpers/oauth";
import { confirmationToken } from "./helpers/confirm";
import { type Rpc, rpc } from "./helpers/tasks";
import { testWebhookSecret } from "./helpers/webhooks";

// ---- 1. static: no raw error in a log line ----------------------------------

const SOURCES = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

// What prints an error's own text. `error`/`err` are the names our catch
// blocks use; `.stack` is wrong whatever it is called.
const RAW_ERROR = /String\((?:error|err)\)|\b(?:error|err)\.message\b|\.stack\b/;

// Every console.log/warn/error/info call in `text`, from `console.` to its
// closing parenthesis (calls often span lines). Quoted strings are skipped
// while counting, so a "(" inside a message doesn't throw the count off.
function consoleCalls(text: string): { line: number; call: string }[] {
  const calls: { line: number; call: string }[] = [];
  for (const match of text.matchAll(/console\.(?:log|warn|error|info)\(/g)) {
    const start = match.index;
    let depth = 0;
    let i = start + match[0].length - 1; // at the opening "("
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === '"' || c === "'" || c === "`") {
        // Skip to the closing quote (escapes respected).
        for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
        continue;
      }
      if (c === "(") depth++;
      if (c === ")" && --depth === 0) break;
    }
    calls.push({ line: text.slice(0, start).split("\n").length, call: text.slice(start, i + 1) });
  }
  return calls;
}

describe("log lines (static)", () => {
  it("finds the console calls it checks, including ones that span lines", () => {
    const all = Object.values(SOURCES).flatMap(consoleCalls);
    expect(all.length).toBeGreaterThan(20);
    expect(all.some(({ call }) => call.includes("\n"))).toBe(true);
    // The scanner itself: it catches each form, and stops at the right ")".
    const sample = 'console.warn("x (y)", {\n  a: 1,\n  error: String(error),\n}); String(error);';
    expect(consoleCalls(sample)).toEqual([{ line: 1, call: 'console.warn("x (y)", {\n  a: 1,\n  error: String(error),\n})' }]);
    for (const raw of ["String(err)", "error.message.slice(0, 9)", "e.stack"]) expect(RAW_ERROR.test(raw)).toBe(true);
    expect(RAW_ERROR.test("...errorForLog(error)")).toBe(false);
  });

  it("no console call prints an error's own text: they use errorForLog (src/security/log.ts)", () => {
    const offenders = Object.entries(SOURCES).flatMap(([path, text]) =>
      consoleCalls(text)
        .filter(({ call }) => RAW_ERROR.test(call))
        .map(({ line }) => `${path.replace("../", "")}:${line}`),
    );
    expect(offenders).toEqual([]);
  });
});

// ---- 2. dynamic: a real flow, every log line recorded ------------------------

// The test values of the Worker's secrets (vitest.config.ts). Written here as
// literals on purpose: they protect nothing, and this test must not read env.
const BETTER_AUTH_SECRET = "test-only-secret-at-least-32-characters-long";
const REQUEST_STATE_KEY = "test-only-request-state-key-of-at-least-32-bytes";
const PASSWORD = "correct-horse-battery"; // what test/helpers/oauth.ts signs up with

const METHODS = ["log", "warn", "error", "info"] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

// Every console call made while `work` runs, each argument as JSON (or as
// itself, when it can't be serialized), in the test and in the Worker: they
// share one isolate in the Workers test pool.
async function recordLogs(work: () => Promise<void>): Promise<string[]> {
  const spies = METHODS.map((method) => vi.spyOn(console, method));
  await work();
  return spies.flatMap((spy) =>
    spy.mock.calls.flatMap((args: unknown[]) =>
      args.map((arg) => {
        try {
          return typeof arg === "string" ? arg : (JSON.stringify(arg) ?? String(arg));
        } catch {
          return String(arg);
        }
      }),
    ),
  );
}

// A new user (admin of their own new company) connected through the real
// flow, keeping the refresh token too: connectNewUser drops it.
async function connectAdmin(): Promise<Connection & { refreshToken: string | undefined }> {
  const browser = new Browser();
  const userId = await signUp(browser, `admin-${crypto.randomUUID()}@example.com`);
  const clientId = await registerClient();
  const { verifier, challenge } = await pkce();
  const consentUrl = await authorize(browser, clientId, challenge);
  const { url } = await browser.postJson<{ url: string }>("/api/auth/oauth2/consent", { accept: true, oauth_query: signedQuery(consentUrl) });
  const tokens = await exchangeCode(clientId, new URL(url), verifier);
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    userId,
    orgId: String(jwtPayload(tokens.access_token).org_id),
    browser,
  };
}

const emailOf = async (userId: string) =>
  (await env.AUTH_DB.prepare("SELECT email FROM user WHERE id = ?").bind(userId).first<{ email: string }>())!.email;

const callTool = (token: string, name: string, args: Record<string, unknown>, elicitation = false) =>
  rpc(token, "tools/call", { name, arguments: args }, { tasks: false, elicitation });

describe("secrets in logs and tool results (dynamic)", () => {
  it("a sign-in, read tools, confirmed changes and a refused webhook log and return no secret", async () => {
    const results: unknown[] = []; // every answer the client received
    const sealed: string[] = []; // every requestState and confirmation token minted
    let admin!: Awaited<ReturnType<typeof connectAdmin>>;
    let member!: Connection;
    const webhookSecret = testWebhookSecret();

    const logs = await recordLogs(async () => {
      admin = await connectAdmin();
      member = await connectMemberOf(admin.orgId);
      const memberEmail = await emailOf(member.userId);

      // Read tools, as admin and member.
      for (const token of [admin.accessToken, member.accessToken]) {
        results.push(await callTool(token, "whoami", {}));
        results.push(await callTool(token, "list_company_members", {}));
      }

      // invite_member as admin, confirmed through an SDK client with the
      // two-call fallback (test/helpers/confirm.ts callConfirmed, step by
      // step here so the token can be kept).
      const client: Client = await mcpClient(admin.accessToken);
      try {
        const args = { email: `invited-${crypto.randomUUID()}@example.com`, role: "admin" };
        const first = await client.callTool({ name: "invite_member", arguments: args });
        const token = confirmationToken(first as { content?: unknown });
        expect(token, JSON.stringify(first)).toBeDefined();
        sealed.push(token!);
        const second = await client.callTool({ name: "invite_member", arguments: { ...args, confirmation: token } });
        expect(second.isError, JSON.stringify(second)).toBeFalsy();
        // The invite link in `second` is returned on purpose (a documented
        // decision), so it isn't on the list of secrets below.
        results.push(first, second);
      } finally {
        await client.close();
      }

      // remove_member through the form (elicitation) path.
      const asked = await callTool(admin.accessToken, "remove_member", { email: memberEmail }, true);
      expect(asked.result?.resultType, JSON.stringify(asked)).toBe("input_required");
      sealed.push(String(asked.result?.requestState));
      const removed = await rpc(
        admin.accessToken,
        "tools/call",
        {
          name: "remove_member",
          arguments: { email: memberEmail },
          inputResponses: { confirm: { action: "accept", content: { typed: memberEmail } } },
          requestState: asked.result?.requestState,
        },
        { tasks: false, elicitation: true },
      );
      expect(removed.result?.isError, JSON.stringify(removed)).toBeFalsy();
      results.push(asked, removed);

      // events/subscribe as admin, to an address our URL check refuses before
      // any network call (a private IP), so the secret is handled but never sent.
      const subscribed: Rpc = await rpc(admin.accessToken, "events/subscribe", {
        name: "order.created",
        arguments: {},
        delivery: { mode: "webhook", url: "https://10.0.0.5/x", secret: webhookSecret },
      });
      expect(subscribed.error?.code, JSON.stringify(subscribed)).toBe(-32602);
      results.push(subscribed);
    });

    // The spies did see the Worker's log lines (else the test proves nothing).
    expect(logs.some((line) => line.includes("events.subscribe_attempt"))).toBe(true);

    const secrets: Record<string, string> = {
      "the admin's access token": admin.accessToken,
      "the member's access token": member.accessToken,
      BETTER_AUTH_SECRET,
      REQUEST_STATE_KEY,
      "the webhook secret": webhookSecret,
      "the sign-up password": PASSWORD,
    };
    if (admin.refreshToken) secrets["the admin's refresh token"] = admin.refreshToken;
    // A webhook secret is also checked without its prefix, in case only the
    // random part was printed.
    secrets["the webhook secret's random part"] = webhookSecret.slice("whsec_".length);

    const answers = JSON.stringify(results);
    for (const [what, value] of Object.entries(secrets)) {
      expect(value.length, what).toBeGreaterThan(10);
      expect(logs.filter((line) => line.includes(value)), `${what} in a log line`).toEqual([]);
      expect(answers.includes(value), `${what} in a tool result`).toBe(false);
    }
    // Confirmations are sealed, but a log is no place for them either. (They
    // are in the asking answers by design: that is how they reach the client.)
    expect(sealed.length).toBe(2);
    for (const value of sealed) expect(logs.filter((line) => line.includes(value)), "a confirmation in a log line").toEqual([]);
  });
});
