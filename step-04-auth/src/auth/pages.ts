// The three pages a person sees while connecting Stockroom to Claude or
// ChatGPT. Better Auth's authorize step redirects here (options.ts sets the
// paths), with a signed query string describing the OAuth request.
//
//   /sign-in         sign in, or create an account
//   /select-company  pick a company (only for people in more than one)
//   /consent         allow or deny the AI app's access
//
// Each page sends that signed query back with its form, as `oauth_query`, so
// Better Auth can carry on with the same request. Anyone could edit the URL,
// but not the signature, so a tampered query is refused.
//
// Plain server-rendered HTML with a few lines of script: no build step and
// no framework (React arrives with widgets in step 9).

import { env } from "cloudflare:workers";
import { getAuth } from "./auth";
import { listCompanies } from "./companies";

const SCOPE_TEXT: Record<string, string> = {
  openid: "Confirm who you are",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected without asking you to sign in again",
};

export async function signInPage(): Promise<Response> {
  return page(
    "Sign in to Stockroom",
    `<h1>Sign in to Stockroom</h1>
     <p class="muted" id="intro">Sign in to connect your Stockroom notes.</p>
     <form id="form">
       <label id="name-row" hidden>Your name <input name="name" autocomplete="name" maxlength="100"></label>
       <label>Email <input name="email" type="email" autocomplete="email" required maxlength="254"></label>
       <label>Password <input name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></label>
       <button type="submit" id="submit">Sign in</button>
     </form>
     <p class="muted"><a href="#" id="toggle">New here? Create an account</a></p>
     <p class="error" id="error" role="alert"></p>`,
    `let signUp = false;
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
       if (!follow(data)) done("You're signed in. You can close this tab.");
     });`,
  );
}

export async function selectCompanyPage(request: Request): Promise<Response> {
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) return expired();

  const companies = await listCompanies(env.AUTH_DB, session.user.id);
  const options = companies
    .map(
      (c, i) =>
        `<label class="choice"><input type="radio" name="company" value="${escapeHtml(c.id)}" ${i === 0 ? "checked" : ""}>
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
  const db = env.AUTH_DB;
  const client = await db
    .prepare("SELECT name, uri FROM oauthClient WHERE clientId = ?")
    .bind(url.searchParams.get("client_id") ?? "")
    .first<{ name: string | null; uri: string | null }>();
  const company = await db
    .prepare("SELECT name FROM organization WHERE id = ?")
    .bind(session.session.activeOrganizationId ?? "")
    .first<{ name: string }>();

  // The client's name comes from its own metadata, so it is escaped like any
  // other untrusted text.
  const clientName = escapeHtml(client?.name || "An AI app");
  const scopes = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
  const scopeList = scopes.map((s) => `<li>${escapeHtml(SCOPE_TEXT[s] ?? s)}</li>`).join("");

  return page(
    "Allow access?",
    `<h1>Allow ${clientName} to use Stockroom?</h1>
     <p>${clientName} will be able to read and change your notes in
        <strong>${escapeHtml(company?.name ?? "your company")}</strong>,
        signed in as <strong>${escapeHtml(session.user.email)}</strong>.</p>
     ${client?.uri ? `<p class="muted">App website: ${escapeHtml(client.uri)}</p>` : ""}
     ${scopeList ? `<p>It will also be able to:</p><ul>${scopeList}</ul>` : ""}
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
function page(title: string, body: string, script: string, status = 200): Response {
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

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
