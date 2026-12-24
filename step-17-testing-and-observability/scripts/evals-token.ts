// The evals' sign-in to the deployed server.
//
//   npm run evals:sign-in     once: opens the server's own sign-in page in your
//                             browser. Sign in as your test user and approve.
//   npm run oracle:sign-in    the same for the second test user (Omar), for
//                             npm run oracle. Opens a private Chrome window,
//                             so the first user's sign-in isn't reused.
//
// It connects the way any AI app does (register, PKCE, consent) and asks for
// sales:read only, so whatever the model tries, the server refuses a change.
// The refresh token goes in .dev.vars.evals (git-ignored, only you can read
// it); npm run evals swaps it for a 15-minute access token on each run. You
// type your password into the server's page, never into this script.

import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

export const SERVER = "https://learn-mcp-step-17.stockroom-16.workers.dev";
export const MCP_URL = `${SERVER}/mcp`;
const OAUTH = `${SERVER}/api/auth/oauth2`;
const SCOPE = "offline_access sales:read";
// One git-ignored file for each test user.
const FILES = { sara: ".dev.vars.evals", omar: ".dev.vars.evals-omar" };
export type TestUser = keyof typeof FILES;
const COMMAND: Record<TestUser, string> = { sara: "npm run evals:sign-in", omar: "npm run oracle:sign-in" };
const fileOf = (user: TestUser) => join(import.meta.dirname, "..", FILES[user]);
const WAIT_MINUTES = 15;

interface Saved {
  client_id: string;
  refresh_token: string;
}

export async function accessToken(user: TestUser = "sara"): Promise<string> {
  let saved: Saved;
  try {
    saved = JSON.parse(await readFile(fileOf(user), "utf8")) as Saved;
  } catch {
    throw new Error(`Not signed in yet as ${user}. Run: ${COMMAND[user]}`);
  }
  return exchange(user, saved.client_id, { grant_type: "refresh_token", refresh_token: saved.refresh_token });
}

async function signIn(user: TestUser): Promise<void> {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  let finish!: (code: string) => void;
  let fail!: (error: Error) => void;
  const code = new Promise<string>((resolve, reject) => [finish, fail] = [resolve, reject]);

  // The browser comes back here with the code. Only this computer can reach it.
  const listener = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") return void response.writeHead(404).end();
    const ok = url.searchParams.get("state") === state && url.searchParams.has("code");
    response.writeHead(ok ? 200 : 400, { "content-type": "text/plain; charset=utf-8" });
    response.end(ok ? "Signed in. You can close this tab." : "The sign-in didn't complete. Go back to the terminal.");
    if (ok) finish(url.searchParams.get("code")!);
    // A stray request with the wrong state must not end the wait.
    else if (url.searchParams.get("state") === state) fail(new Error(`The server said: ${url.searchParams.get("error") ?? "no code"}`));
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const redirect = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/callback`;
  const timer = setTimeout(() => fail(new Error(`Nobody signed in within ${WAIT_MINUTES} minutes.`)), WAIT_MINUTES * 60_000);

  try {
    const registered = await fetch(`${OAUTH}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Stockroom evals", redirect_uris: [redirect], token_endpoint_auth_method: "none" }),
    });
    if (!registered.ok) throw new Error(`Registering failed: HTTP ${registered.status}`);
    const { client_id } = (await registered.json()) as { client_id: string };

    const page = new URL(`${OAUTH}/authorize`);
    page.search = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: redirect,
      scope: SCOPE,
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      resource: MCP_URL,
    }).toString();
    const where = user === "omar" ? "in a private window" : "in the browser";
    console.log(`Sign in as ${user} ${where}. If no page opened, open this yourself ${where}:\n${page}\n`);
    const privately = user === "omar" ? ["-na", "Google Chrome", "--args", "--incognito"] : [];
    if (process.platform === "darwin") execFile("open", [...privately, page.toString()], () => {});

    await exchange(user, client_id, { grant_type: "authorization_code", code: await code, redirect_uri: redirect, code_verifier: verifier });
    console.log(`✓ Signed in as ${user}, read-only. Now run: npm run ${user === "omar" ? "oracle" : "evals"}`);
  } finally {
    clearTimeout(timer);
    listener.close();
    listener.closeAllConnections();
  }
}

// Gets an access token and saves the new refresh token: the server replaces it
// each time, and the old one stops working.
async function exchange(user: TestUser, clientId: string, grant: Record<string, string>): Promise<string> {
  const response = await fetch(`${OAUTH}/token`, { method: "POST", body: new URLSearchParams({ ...grant, client_id: clientId, resource: MCP_URL }) });
  if (!response.ok) throw new Error(`The server refused the sign-in (HTTP ${response.status}). Run: ${COMMAND[user]}`);
  const token = (await response.json()) as { access_token: string; refresh_token?: string };
  if (!token.refresh_token) throw new Error("The server gave no refresh token.");
  // Write beside the file, then swap, so a crash never leaves half a token.
  const file = fileOf(user);
  await writeFile(`${file}.new`, JSON.stringify({ client_id: clientId, refresh_token: token.refresh_token } satisfies Saved), { mode: 0o600 });
  await chmod(`${file}.new`, 0o600);
  await rename(`${file}.new`, file);
  return token.access_token;
}

if (import.meta.main) {
  signIn(process.argv[2] === "omar" ? "omar" : "sara").catch((error: unknown) => {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
