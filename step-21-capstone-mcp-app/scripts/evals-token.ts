// The evals' and the oracle's sign-in to a deployed server: staging, or
// production with `-- --env production`.
//
//   npm run evals:sign-in     once: opens the server's own sign-in page in your
//                             browser. Sign in as Indus's manager and approve.
//   npm run oracle:sign-in    the same for the other test company (Margalla), for
//                             npm run oracle. Opens a private Chrome window,
//                             so the first user's sign-in isn't reused.
//
// It connects the way any AI app does (register, PKCE, consent) and asks for
// inventory:read only, so whatever the model tries, the server refuses a change.
// The refresh token goes in .dev.vars.evals-<environment> (git-ignored, only
// you can read it); npm run evals swaps it for a 15-minute access token on each run. You
// type your password into the server's page, never into this script.

import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { SCOPE, signInForCi } from "./ci-sign-in.ts";
import { chosenEnvironment, type Deployed, readEnvironment } from "./environment.ts";

export const ENVIRONMENT = chosenEnvironment();
const SERVER = readEnvironment(ENVIRONMENT).origin;
export const MCP_URL = `${SERVER}/mcp`;
const OAUTH = `${SERVER}/api/auth/oauth2`;
// One git-ignored file for each test user in each environment: a sign-in to
// one server means nothing to the other.
export type TestUser = "indus" | "margalla";
// People sign up separately in each environment, so the two test companies
// have different IDs in each. (IDs aren't secrets: they open nothing.)
const COMPANIES: Record<Deployed, Record<TestUser, string>> = {
  staging: { indus: "vUo3hbhtsRw5U7dCYXyCTC93e50wm2LS", margalla: "xCEk1jc6Ny1sEXAVJmj1MLkCsr2wqLCs" },
  production: { indus: "REPLACE_WITH_PRODUCTION_INDUS", margalla: "REPLACE_WITH_PRODUCTION_MARGALLA" },
};
export const COMPANY = COMPANIES[ENVIRONMENT];
const COMMAND: Record<TestUser, string> = {
  indus: `npm run evals:sign-in -- --env ${ENVIRONMENT}`,
  margalla: `npm run oracle:sign-in -- --env ${ENVIRONMENT}`,
};
const fileOf = (user: TestUser) => join(import.meta.dirname, "..", `.dev.vars.evals-${ENVIRONMENT}-${user}`);
const WAIT_MINUTES = 15;

interface Saved {
  client_id: string;
  refresh_token: string;
}

export async function accessToken(user: TestUser = "indus"): Promise<string> {
  // In CI there is no saved sign-in: the evals' own user signs in with the
  // password in the step-21-staging environment's secrets.
  const { EVALS_EMAIL, EVALS_PASSWORD } = process.env;
  if (EVALS_EMAIL && EVALS_PASSWORD) {
    if (ENVIRONMENT !== "staging" || user !== "indus") throw new Error("The CI sign-in is for staging, in Indus's company, only.");
    return signInForCi(SERVER, { email: EVALS_EMAIL, password: EVALS_PASSWORD, company: COMPANY.indus });
  }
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
    const where = user === "margalla" ? "in a private window" : "in the browser";
    console.log(`Sign in to ${ENVIRONMENT} as ${user} ${where}. If no page opened, open this yourself ${where}:\n${page}\n`);
    const privately = user === "margalla" ? ["-na", "Google Chrome", "--args", "--incognito"] : [];
    if (process.platform === "darwin") execFile("open", [...privately, page.toString()], () => {});

    await exchange(user, client_id, { grant_type: "authorization_code", code: await code, redirect_uri: redirect, code_verifier: verifier });
    console.log(`✓ Signed in as ${user}, read-only. Now run: npm run ${user === "margalla" ? "oracle" : "evals"} -- --env ${ENVIRONMENT}`);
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
  signIn(process.argv[2] === "margalla" ? "margalla" : "indus").catch((error: unknown) => {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
