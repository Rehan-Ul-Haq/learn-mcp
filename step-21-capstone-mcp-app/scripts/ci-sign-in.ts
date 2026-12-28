// Signs the evals' own test user in to staging without a browser window, for CI.
//
// On your computer the evals use a saved sign-in (scripts/evals-token.ts). CI
// can't: the server replaces that sign-in's refresh token every time it is
// used, and a workflow can't save the new one back as a secret. So CI signs in
// afresh on each run, by the same steps a person takes: password, company,
// consent, code. Nothing on the server is relaxed for it.
//
// The user is a plain staff member of the test company, made for this and nothing
// else, and the token has the inventory:read scope only. The caller refuses to use
// it on production.

import { createHash, randomBytes } from "node:crypto";

// Where the server sends the code. Nothing listens there: the script reads the
// code from the address itself.
const REDIRECT = "http://127.0.0.1/callback";
export const SCOPE = "offline_access inventory:read";

interface Account {
  email: string;
  password: string;
  company: string; // chosen on the company page, if the account has several
}

export async function signInForCi(origin: string, account: Account): Promise<string> {
  const cookies = new Map<string, string>();

  async function send(path: string, body?: unknown): Promise<Response> {
    const response = await fetch(new URL(path, origin), {
      method: body === undefined ? "GET" : "POST",
      redirect: "manual",
      headers: {
        origin,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(cookies.size > 0 ? { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; ") } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";", 1)[0];
      cookies.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
    }
    return response;
  }
  // Names the step that failed, never what was sent or answered: this is
  // printed in a public log.
  async function post<T>(step: string, path: string, body: unknown): Promise<T> {
    const response = await send(`/api/auth${path}`, body);
    if (!response.ok) throw new Error(`CI sign-in: ${step} failed (HTTP ${response.status}).`);
    return (await response.json()) as T;
  }

  await post("the email and password", "/sign-in/email", { email: account.email, password: account.password });
  const { client_id } = await post<{ client_id: string }>("registering the client", "/oauth2/register", {
    client_name: "Stockroom evals (CI)",
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
  });

  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const resource = `${origin}/mcp`;
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT,
    scope: SCOPE,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource,
  });
  const started = await send(`/api/auth/oauth2/authorize?${query}`);
  // A browser gets a redirect here. A script gets the next address as JSON,
  // like every answer below: Better Auth tells them apart by the headers.
  if (!started.ok) throw new Error(`CI sign-in: starting the authorization failed (HTTP ${started.status}).`);
  const first = (await started.json()) as { url?: string };
  if (!first.url) throw new Error("CI sign-in: the server didn't say which page comes first.");

  // Each page says what it needs next, until the answer is the callback.
  let page = new URL(first.url, origin);
  for (let i = 0; page.origin === origin && i < 5; i++) {
    const oauth_query = signedPart(page);
    let next: { url: string };
    if (page.pathname === "/select-account") {
      next = await post("choosing the account", "/oauth2/continue", { selected: true, oauth_query });
    } else if (page.pathname === "/select-company") {
      await post("choosing the company", "/organization/set-active", { organizationId: account.company });
      next = await post("choosing the company", "/oauth2/continue", { postLogin: true, oauth_query });
    } else if (page.pathname === "/consent") {
      next = await post("consent", "/oauth2/consent", { accept: true, oauth_query });
    } else {
      throw new Error(`CI sign-in: stopped at an unexpected page, ${page.pathname}.`);
    }
    page = new URL(next.url, origin);
  }
  const code = page.searchParams.get("code");
  if (page.origin + page.pathname !== REDIRECT || page.searchParams.get("state") !== state || !code) throw new Error("CI sign-in: the server gave no code.");

  const swapped = await fetch(`${origin}/api/auth/oauth2/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier, resource }),
  });
  if (!swapped.ok) throw new Error(`CI sign-in: swapping the code failed (HTTP ${swapped.status}).`);
  return ((await swapped.json()) as { access_token: string }).access_token;
}

// What the sign-in pages send back: only the part of the address the server signed.
function signedPart(page: URL): string {
  const signed = new Set(page.searchParams.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [name, value] of page.searchParams) if (name === "sig" || name === "ba_param" || signed.has(name)) out.append(name, value);
  return out.toString();
}
