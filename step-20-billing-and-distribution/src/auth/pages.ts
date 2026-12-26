// The three pages a person sees while connecting Stockroom to Claude or
// ChatGPT. Better Auth's authorize step redirects here (options.ts sets the
// paths), with a signed query string describing the OAuth request.
//
//   /sign-in         sign in, create an account, or sign in with your company (SSO)
//   /select-account  already signed in: continue as that person, or switch
//   /select-company  pick a company (only for people in more than one)
//   /consent         allow or deny the AI app's access
//   /accept-invite   join a company you were invited to
//   /signed-in       "you're signed in" after a sign-in outside a connect flow
//
// Each page sends that signed query back with its form, as `oauth_query`, so
// Better Auth can carry on with the same request. Anyone could edit the URL,
// but not the signature, so a tampered query is refused.
//
// Plain server-rendered HTML with a few lines of script: no build step and
// no framework (React arrives with widgets in step 9).

import { env } from "cloudflare:workers";
import { getAuth } from "./auth";
import { effectiveCompany, listCompanies } from "./companies";
import { COMPANY_ADMIN, SALES_READ, SALES_WRITE } from "./scopes";

// What each scope lets the app do, in plain words, on the consent page.
// Step 16 adds Stockroom's own three (src/auth/scopes.ts).
const SCOPE_TEXT: Record<string, string> = {
  openid: "Confirm who you are",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected without asking you to sign in again",
  [SALES_READ]: "Read your company's sales data: orders, customers, products, totals, policies and events",
  [SALES_WRITE]: "Create orders and draft orders, and start sales reports, in your name",
  [COMPANY_ADMIN]:
    "Manage your company: members, settings, the playbook, policy documents, bulk imports, report approval and webhooks " +
    "(only if you are an admin; members are still refused)",
};

export async function signInPage(): Promise<Response> {
  return page(
    "Sign in to Stockroom",
    `<h1>Sign in to Stockroom</h1>
     <p class="muted" id="intro">Sign in to connect your Stockroom sales data.</p>
     <form id="form">
       <label id="name-row" hidden>Your name <input name="name" autocomplete="name" maxlength="100"></label>
       <label>Email <input name="email" type="email" autocomplete="email" required maxlength="254"></label>
       <label>Password <input name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></label>
       <button type="submit" id="submit">Sign in</button>
     </form>
     <p class="muted"><a href="#" id="toggle">New here? Create an account</a></p>
     <hr>
     <form id="sso-form">
       <p class="muted">Does your company use single sign-on (Okta, Microsoft Entra ID, Google Workspace)?</p>
       <label>Work email <input name="email" type="email" autocomplete="email" required maxlength="254"></label>
       <button type="submit" class="secondary">Sign in with your company (SSO)</button>
     </form>
     <p class="error" id="error" role="alert"></p>`,
    `const params = new URLSearchParams(location.search);
     // Outside an AI app's connect flow, the only pages we return to after
     // signing in. A fixed list, so a link can't send people anywhere else.
     const wanted = params.get("return_to") || "";
     const returnTo = wanted === "/sso-setup" || wanted === "/plans" || /^\\/billing\\/checkout\\/[0-9a-f-]{36}$/.test(wanted) || /^\\/accept-invite\\?id=[A-Za-z0-9_-]{1,64}$/.test(wanted) ? wanted : null;
     // The SSO plugin sends people back here with ?error=... if it fails.
     const ssoErrors = {
       "account not linked": "An account with this email already exists. Sign in with your email and password instead.",
       "account_not_linked": "An account with this email already exists. Sign in with your email and password instead.",
     };
     if (params.get("error")) {
       document.getElementById("error").textContent =
         ssoErrors[params.get("error")] || "Single sign-on failed: " + (params.get("error_description") || params.get("error"));
     }
     let signUp = false;
     document.getElementById("toggle").onclick = (e) => {
       e.preventDefault();
       signUp = !signUp;
       document.getElementById("name-row").hidden = !signUp;
       document.getElementById("submit").textContent = signUp ? "Create account" : "Sign in";
       document.getElementById("toggle").textContent = signUp ? "Already have an account? Sign in" : "New here? Create an account";
       document.querySelector("[name=password]").autocomplete = signUp ? "new-password" : "current-password";
     };
     run("form", async (form) => {
       const body = { email: form.email.value, password: form.password.value };
       if (signUp) body.name = form.name.value || form.email.value;
       const data = await post(signUp ? "/sign-up/email" : "/sign-in/email", body);
       if (follow(data)) return;
       if (returnTo) location.href = returnTo;
       else done("You're signed in. You can close this tab.");
     });
     // SSO: Better Auth finds the company's identity provider from the email's
     // domain and answers with its sign-in address. During a connect flow,
     // post() also sends the signed oauth_query, which Better Auth seals into
     // the round trip, so after the company's sign-in the same AI app
     // authorization carries on (company picker, consent).
     run("sso-form", async (form) => {
       follow(await post("/sign-in/sso", {
         email: form.email.value,
         callbackURL: returnTo || "/signed-in",
         // Back to this same page (with its signed query) to show the error.
         errorCallbackURL: location.pathname + location.search,
       }));
     });`,
  );
}

// Shown only when the browser is already signed in to Stockroom.
export async function selectAccountPage(request: Request): Promise<Response> {
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) return expired();
  return page(
    "Choose an account",
    `<h1>Connect as ${escapeHtml(session.user.name)}?</h1>
     <p>This browser is signed in to Stockroom as <strong>${escapeHtml(session.user.email)}</strong>.</p>
     <form id="form"><button type="submit">Continue</button></form>
     <p><a href="#" id="switch">Use a different account</a></p>
     <p class="error" id="error" role="alert"></p>`,
    `run("form", async () => { follow(await post("/oauth2/continue", { selected: true })); });
     // The same signed request, on the sign-in page. Signing in there replaces
     // this browser's session. Apps already connected keep working.
     document.getElementById("switch").onclick = (e) => { e.preventDefault(); location.href = "/sign-in" + location.search; };`,
  );
}

export async function selectCompanyPage(request: Request): Promise<Response> {
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) return expired();

  const companies = await listCompanies(env.AUTH_DB, session.user.id);
  if (companies.length === 0) {
    return page(
      "No company",
      `<h1>You're not in a company on Stockroom</h1>
       <p>You signed in as <strong>${escapeHtml(session.user.email)}</strong>, but you don't belong to any company,
          so there is nothing to connect. Ask an admin of your company to add you.</p>`,
      "",
      403,
    );
  }
  // Start on the session's company: for SSO staff, the one they signed in with.
  const current = companies.find((c) => c.id === session.session.activeOrganizationId) ?? companies[0];
  const options = companies
    .map(
      (c) =>
        `<label class="choice"><input type="radio" name="company" value="${escapeHtml(c.id)}" ${c === current ? "checked" : ""}>
           ${escapeHtml(c.name)} <span class="muted">(${escapeHtml(c.role)})</span></label>`,
    )
    .join("");

  return page(
    "Choose a company",
    `<h1>Choose a company</h1>
     <p class="muted">You belong to more than one company. The AI app will only see this company's data.</p>
     <form id="form">${options}<button type="submit">Continue</button></form>
     <p class="error" id="error" role="alert"></p>`,
    `run("form", async (form) => {
       await post("/organization/set-active", { organizationId: form.company.value });
       follow(await post("/oauth2/continue", { postLogin: true }));
     });`,
  );
}

export async function consentPage(request: Request): Promise<Response> {
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) return expired();

  const url = new URL(request.url);
  // Exactly one of each: a link with two client_id values could show one app
  // here while the signed query names another.
  const clientIds = url.searchParams.getAll("client_id");
  const redirectUris = url.searchParams.getAll("redirect_uri");
  if (clientIds.length !== 1 || redirectUris.length !== 1) return expired();
  const [clientId] = clientIds;
  const [redirectUri] = redirectUris;

  const db = env.AUTH_DB;
  const client = await db
    .prepare("SELECT name, uri, redirectUris FROM oauthClient WHERE clientId = ?")
    .bind(clientId)
    .first<{ name: string | null; uri: string | null; redirectUris: string }>();
  // Only show where the user will be sent if it is one of the app's own
  // registered addresses (Better Auth refuses any other on Allow anyway).
  if (!client || !parseList(client.redirectUris).some((registered) => redirectMatches(registered, redirectUri))) return expired();
  // The same company the token will carry (see effectiveCompany).
  const companyId = await effectiveCompany(db, session.user.id, session.session.activeOrganizationId);
  const company = await db
    .prepare("SELECT name FROM organization WHERE id = ?")
    .bind(companyId ?? "")
    .first<{ name: string }>();

  // The client's name comes from its own metadata, so it is escaped like any
  // other untrusted text. It is also NOT proof of who the app is: anyone can
  // register a client called "Claude". What can be trusted is the website
  // behind it. A CIMD client's ID is the HTTPS address of its metadata
  // document, so its host (claude.ai, chatgpt.com) really published it. A
  // self-registered (DCR) client proves nothing, so we say so, and in both
  // cases show where the user will be sent after Allow: an attacker's app
  // must send the code to the attacker's own site.
  const clientName = escapeHtml(client.name || "An AI app");
  const identity = clientId.startsWith("https://")
    ? `<p class="muted">Published by <strong>${escapeHtml(new URL(clientId).host)}</strong>.</p>`
    : `<p class="warning">This app registered itself, so its name is not verified. Only allow it if you just started connecting Stockroom from it.</p>`;
  const destination = `<p class="muted">After you answer, you'll be sent to <strong>${escapeHtml(hostOf(redirectUri))}</strong>.</p>`;
  const scopes = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
  const scopeList = scopes.map((s) => `<li>${escapeHtml(SCOPE_TEXT[s] ?? s)}</li>`).join("");

  return page(
    "Allow access?",
    `<h1>Allow ${clientName} to use Stockroom?</h1>
     <p>${clientName} will act in
        <strong>${escapeHtml(company?.name ?? "your company")}</strong>,
        signed in as <strong>${escapeHtml(session.user.email)}</strong>.</p>
     ${identity}
     ${destination}
     ${scopeList ? `<p>It is asking to:</p><ul>${scopeList}</ul>` : ""}
     <form id="form">
       <button type="submit" name="accept" value="yes">Allow</button>
       <button type="submit" name="accept" value="no" class="secondary">Deny</button>
     </form>
     <p class="error" id="error" role="alert"></p>`,
    `run("form", async (form, submitter) => {
       follow(await post("/oauth2/consent", { accept: submitter.value === "yes" }));
     });`,
  );
}

// Where an invited person joins the company. The link alone isn't enough: they
// must sign in with the email address that was invited.
export async function acceptInvitePage(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) {
    const returnTo = encodeURIComponent(`/accept-invite?id=${id}`);
    return page(
      "Join a company",
      `<h1>Join a company on Stockroom</h1>
       <p>Sign in, or create an account, with the email address that was invited.</p>
       <p><a href="/sign-in?return_to=${returnTo}">Continue</a></p>`,
      "",
      401,
    );
  }

  const invitation = await env.AUTH_DB.prepare(
    `SELECT o.name, i.role, i.expiresAt FROM invitation i JOIN organization o ON o.id = i.organizationId
      WHERE i.id = ? AND i.email = ? AND i.status = 'pending'`,
  )
    .bind(id, session.user.email.toLowerCase())
    .first<{ name: string; role: string; expiresAt: string }>();
  // One answer for every reason, so a link tells a stranger nothing.
  if (!invitation || new Date(invitation.expiresAt) < new Date()) {
    return page(
      "Invitation not valid",
      `<h1>This invitation isn't valid</h1>
       <p>It may have expired or been used, or it was made for a different email address.
          You're signed in as <strong>${escapeHtml(session.user.email)}</strong>.</p>
       <p><a href="/sign-in?return_to=${encodeURIComponent(`/accept-invite?id=${id}`)}">Use a different account</a></p>`,
      "",
      404,
    );
  }
  return page(
    "Join a company",
    `<h1>Join ${escapeHtml(invitation.name)}?</h1>
     <p>You'll join as <strong>${escapeHtml(invitation.role)}</strong>, signed in as <strong>${escapeHtml(session.user.email)}</strong>.</p>
     <form id="form"><input type="hidden" name="invitation" value="${escapeHtml(id)}"><button type="submit">Join</button></form>
     <p class="error" id="error" role="alert"></p>`,
    `run("form", async (form) => {
       await post("/organization/accept-invitation", { invitationId: form.invitation.value });
       done("You've joined. Now connect Stockroom in Claude or ChatGPT and choose this company.");
     });`,
  );
}

export async function signedInPage(): Promise<Response> {
  return page("Signed in", `<h1>You're signed in</h1><p>You can close this tab.</p>`, "");
}

function expired(): Response {
  return page(
    "Sign-in expired",
    `<h1>Your sign-in has expired</h1>
     <p>Go back to Claude or ChatGPT and connect Stockroom again.</p>`,
    "",
    401,
  );
}

// The shared page shell, with a strict Content Security Policy: only our own
// inline script (marked with a one-time nonce) runs, the page can only call
// our own origin, and no other site can frame it (clickjacking).
export function page(title: string, body: string, script: string, status = 200): Response {
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style nonce="${nonce}">
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1f2328; background: #fff; }
  @media (prefers-color-scheme: dark) { body { color: #e6edf3; background: #0d1117; } input { background: #161b22; color: inherit; } }
  h1 { font-size: 1.4rem; }
  label { display: block; margin: .75rem 0; }
  input:not([type=radio]) { display: block; width: 100%; box-sizing: border-box; padding: .5rem; margin-top: .25rem; border: 1px solid #8b949e; border-radius: 6px; font: inherit; }
  .choice { padding: .5rem; border: 1px solid #8b949e; border-radius: 6px; }
  button { padding: .55rem 1.1rem; margin: .75rem .5rem 0 0; border: 0; border-radius: 6px; background: #1f6feb; color: #fff; font: inherit; cursor: pointer; }
  button.secondary { background: #6e7781; }
  .muted { color: #6e7781; }
  .error { color: #cf222e; }
  hr { border: 0; border-top: 1px solid #8b949e; margin: 1.5rem 0; }
  code { font: 14px ui-monospace, monospace; word-break: break-all; }
  .warning { padding: .5rem .75rem; border-left: 4px solid #bf8700; background: rgba(191,135,0,.1); }
</style>
</head>
<body>
${body}
<script nonce="${nonce}">
  // Keeps only the signed parts of this page's query: what Better Auth needs
  // to continue the same OAuth request.
  function oauthQuery() {
    const params = new URLSearchParams(location.search);
    const signed = new Set(params.getAll("ba_param"));
    const out = new URLSearchParams();
    for (const [key, value] of params) if (key === "sig" || key === "ba_param" || signed.has(key)) out.append(key, value);
    return out.toString();
  }
  async function post(path, body) {
    const query = oauthQuery();
    const res = await fetch("/api/auth" + path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(query ? { ...body, oauth_query: query } : body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error_description || "Something went wrong (HTTP " + res.status + ")");
    return data;
  }
  // Better Auth answers { redirect: true, url } when the flow moves on.
  function follow(data) {
    if (data && data.url) { location.href = data.url; return true; }
    return false;
  }
  function done(message) { document.body.innerHTML = ""; const p = document.createElement("p"); p.textContent = message; document.body.append(p); }
  function run(formId, handler) {
    const form = document.getElementById(formId);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const error = document.getElementById("error");
      error.textContent = "";
      for (const b of form.querySelectorAll("button")) b.disabled = true;
      try { await handler(form, event.submitter); }
      catch (e) { error.textContent = e.message; }
      finally { for (const b of form.querySelectorAll("button")) b.disabled = false; }
    });
  }
  ${script}
</script>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}

// A redirect URI's host, or the whole URI for an app scheme with no host
// (a desktop app's "com.example.app:/callback").
function hostOf(uri: string): string {
  const parsed = new URL(uri);
  return parsed.host || uri;
}

// Is `requested` one of the app's own return addresses? Exactly equal, with
// one exception: a native app (Claude Code, a desktop client) registers a
// loopback address such as http://localhost/callback and then listens on
// whatever port is free, so for loopback hosts any port matches, as OAuth
// for native apps requires (RFC 8252, section 7.3). Scheme, host, path and
// query must still match exactly, so this can't send a code anywhere but the
// user's own machine. Step 15 found it: Claude Code's sign-in came back as
// http://localhost:<port>/callback and this page said "expired".
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
export function redirectMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  let a: URL;
  let b: URL;
  try {
    a = new URL(registered);
    b = new URL(requested);
  } catch {
    return false;
  }
  return (
    a.protocol === "http:" &&
    b.protocol === "http:" &&
    LOOPBACK_HOSTS.has(a.hostname) &&
    a.hostname === b.hostname &&
    a.pathname === b.pathname &&
    a.search === b.search &&
    a.username === "" &&
    b.username === "" &&
    a.password === "" &&
    b.password === ""
  );
}

function parseList(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
