// /sso-setup: where a company admin links their company's identity provider
// (Okta, Microsoft Entra ID, Google Workspace, ...) so their staff can sign in
// with their work accounts.
//
// Why a page and not an MCP tool: the admin must paste a client secret, and a
// secret typed into a chat ends up in the AI model's context and the chat
// history. A page sends it straight to our server and nowhere else.
//
// Why our own page and not Better Auth's /sso/register endpoint directly:
// those endpoints are closed over HTTP (index.ts), so the only way in is
// through here, where the rules are ours:
//   - only an admin of the company, checked in our member table;
//   - one provider per company, always linked to that company;
//   - the issuer's discovery document is fetched with our hardened fetcher
//     (HTTPS only, public hosts, no redirects, size and time limits);
//   - the provider can't sign anyone in until the company proves it owns the
//     email domain with a DNS TXT record (domainVerification in options.ts).

import { env } from "cloudflare:workers";
import { z } from "zod";
import { getAuth } from "./auth";
import { fetchClientMetadataResource as fetchPublicHttps } from "./cimd-fetch";
import { escapeHtml, page } from "./pages";

// Better Auth names a provider's DNS record _<prefix>-<providerId>.<domain>.
const DNS_TOKEN_PREFIX = "better-auth-token";

// One provider per company, so its ID comes from the company's ID. Lowercase,
// because it becomes part of a DNS name, which ignores case anyway.
export function providerIdFor(orgId: string): string {
  return `co-${orgId.toLowerCase()}`;
}

function callbackUrlFor(providerId: string): string {
  return `${env.BETTER_AUTH_URL}/api/auth/sso/callback/${providerId}`;
}

function dnsRecordName(providerId: string, domain: string): string {
  return `_${DNS_TOKEN_PREFIX}-${providerId}.${domain}`;
}

interface AdminCompany {
  id: string;
  name: string;
}

async function adminCompanies(userId: string): Promise<AdminCompany[]> {
  const { results } = await env.AUTH_DB.prepare(
    `SELECT o.id, o.name FROM member m JOIN organization o ON o.id = m.organizationId
      WHERE m.userId = ? AND m.role = 'admin' ORDER BY o.name`,
  )
    .bind(userId)
    .all<AdminCompany>();
  return results;
}

interface ProviderRow {
  providerId: string;
  issuer: string;
  domain: string;
  domainVerified: number | null;
}

async function providerOf(orgId: string): Promise<ProviderRow | null> {
  return env.AUTH_DB.prepare("SELECT providerId, issuer, domain, domainVerified FROM ssoProvider WHERE organizationId = ?")
    .bind(orgId)
    .first<ProviderRow>();
}

// ---------------------------------------------------------------------------
// The page

export async function ssoSetupPage(request: Request): Promise<Response> {
  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) {
    return page(
      "Set up single sign-on",
      `<h1>Set up single sign-on</h1>
       <p>Sign in first, with the account of a company admin.</p>
       <p><a href="/sign-in?return_to=/sso-setup">Sign in</a></p>`,
      "",
      401,
    );
  }

  const companies = await adminCompanies(session.user.id);
  if (companies.length === 0) {
    return page(
      "Set up single sign-on",
      `<h1>Set up single sign-on</h1>
       <p>Only a company's admins can set up single sign-on, and you're not an admin of any company.</p>`,
      "",
      403,
    );
  }

  const sections = await Promise.all(companies.map(async (company) => companySection(company, await providerOf(company.id))));
  return page(
    "Set up single sign-on",
    `<h1>Set up single sign-on</h1>
     <p class="muted">Signed in as ${escapeHtml(session.user.email)}. Staff who sign in through your identity provider
        join your company as <strong>members</strong>; you can make someone an admin later.</p>
     ${sections.join("<hr>")}
     <p class="error" id="error" role="alert"></p>`,
    SETUP_SCRIPT,
  );
}

function companySection(company: AdminCompany, provider: ProviderRow | null): string {
  const id = escapeHtml(company.id);
  const providerId = providerIdFor(company.id);
  if (!provider) {
    return `<section><h2>${escapeHtml(company.name)}</h2>
      <ol>
        <li>In your identity provider, create an <strong>OIDC web application</strong> for Stockroom.</li>
        <li>Set its sign-in redirect URI to <code>${escapeHtml(callbackUrlFor(providerId))}</code></li>
        <li>Fill in the details it gives you:</li>
      </ol>
      <form data-action="register" data-company="${id}">
        <label>Issuer URL <input name="issuer" type="url" required placeholder="https://your-company.okta.com" maxlength="300"></label>
        <label>Your staff's email domain <input name="domain" required placeholder="your-company.com" maxlength="253"></label>
        <label>Client ID <input name="clientId" required maxlength="300" autocomplete="off"></label>
        <label>Client secret <input name="clientSecret" type="password" required maxlength="500" autocomplete="off"></label>
        <button type="submit">Link identity provider</button>
      </form>
      <div class="result"></div></section>`;
  }
  const verified = provider.domainVerified === 1;
  return `<section><h2>${escapeHtml(company.name)}</h2>
    <p>Linked to <code>${escapeHtml(provider.issuer)}</code> for <strong>@${escapeHtml(provider.domain)}</strong>.</p>
    <p>Sign-in redirect URI: <code>${escapeHtml(callbackUrlFor(provider.providerId))}</code></p>
    ${
      verified
        ? `<p>✅ Domain verified. Your staff can choose "Sign in with your company" when they connect Stockroom.</p>`
        : `<p class="warning">Not active yet: prove you own <strong>${escapeHtml(provider.domain)}</strong> by adding a DNS TXT record.</p>
           <form data-action="dns" data-company="${id}"><button type="submit" class="secondary">Show the DNS record</button></form>
           <form data-action="verify" data-company="${id}"><button type="submit">I've added it: check DNS</button></form>`
    }
    <div class="result"></div></section>`;
}

// Runs in the admin's browser. Posts to our own /sso-setup/... endpoints and
// shows the answer as text (never as HTML).
const SETUP_SCRIPT = `
  for (const form of document.querySelectorAll("form[data-action]")) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const error = document.getElementById("error");
      const result = form.closest("section").querySelector(".result");
      const button = form.querySelector("button");
      error.textContent = "";
      button.disabled = true;
      try {
        const body = { companyId: form.dataset.company };
        for (const input of form.querySelectorAll("input")) body[input.name] = input.value;
        const res = await fetch("/sso-setup/" + form.dataset.action, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || "Something went wrong (HTTP " + res.status + ")");
        const lines = [data.message];
        if (data.dnsRecord) lines.push("Type: TXT", "Name: " + data.dnsRecord.name, "Value: " + data.dnsRecord.value);
        result.textContent = "";
        for (const line of lines) { const p = document.createElement("p"); p.textContent = line; result.append(p); }
        // Don't leave the secret sitting in the page.
        const secret = form.querySelector("[name=clientSecret]");
        if (secret) { secret.value = ""; form.hidden = true; }
      } catch (e) {
        error.textContent = e.message;
      } finally {
        button.disabled = false;
      }
    });
  }
`;

// ---------------------------------------------------------------------------
// The actions behind the page: POST /sso-setup/register, /dns and /verify

const companyOnly = z.object({ companyId: z.string().min(1).max(64) });

const registerBody = companyOnly.extend({
  issuer: z
    .string()
    .trim()
    .url()
    .max(300)
    .refine((v) => v.startsWith("https://"), "The issuer must be an https:// URL."),
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "Enter a domain like your-company.com."),
  clientId: z.string().trim().min(1).max(300),
  clientSecret: z.string().min(1).max(500),
});

// The part of an OIDC discovery document we use.
const discoveryDocument = z.object({
  issuer: z.string().url(),
  authorization_endpoint: z.string().url().startsWith("https://"),
  token_endpoint: z.string().url().startsWith("https://"),
  jwks_uri: z.string().url().startsWith("https://"),
  userinfo_endpoint: z.string().url().startsWith("https://").optional(),
});

export async function ssoSetupAction(request: Request, action: string): Promise<Response> {
  // Same-origin JSON only. A form on another site can't send JSON without a
  // CORS preflight (which we never approve), and the Origin check stops the
  // rest, so no other site can make an admin's browser change settings.
  if (request.headers.get("origin") !== new URL(env.BETTER_AUTH_URL).origin) return fail(403, "Cross-site request refused.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) return fail(415, "Send JSON.");

  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) return fail(401, "Your sign-in has expired. Reload the page and sign in again.");

  const raw: unknown = await request.json().catch(() => null);
  const parsed = (action === "register" ? registerBody : companyOnly).safeParse(raw);
  if (!parsed.success) return fail(400, parsed.error.issues.map((i) => i.message).join(" "));
  const { companyId } = parsed.data;

  // Our own rule first: an admin of THIS company, right now.
  const companies = await adminCompanies(session.user.id);
  if (!companies.some((c) => c.id === companyId)) return fail(403, "Only an admin of this company can set up its single sign-on.");

  const auth = getAuth();
  const providerId = providerIdFor(companyId);
  try {
    if (action === "register") {
      const input = parsed.data as z.infer<typeof registerBody>;
      if (await providerOf(companyId)) return fail(409, "This company already has an identity provider linked.");
      // A domain belongs to one company. Once a company has proved it owns a
      // domain, nobody else can claim it.
      const claimed = await env.AUTH_DB.prepare("SELECT 1 FROM ssoProvider WHERE domain = ? AND domainVerified = 1")
        .bind(input.domain)
        .first();
      if (claimed) return fail(409, `Another company has already verified ${input.domain}.`);

      const discovery = await discover(input.issuer);
      if (typeof discovery === "string") return fail(400, discovery);

      const result = await auth.api.registerSSOProvider({
        headers: request.headers,
        body: {
          providerId,
          // Exactly as the identity provider writes it in its tokens.
          issuer: discovery.issuer,
          domain: input.domain,
          // Better Auth also checks the caller is an admin of this company.
          organizationId: companyId,
          oidcConfig: {
            clientId: input.clientId,
            clientSecret: input.clientSecret,
            // We fetched and checked the discovery document ourselves above,
            // so Better Auth doesn't need to (it would require every company's
            // identity provider to be on our global trusted-origins list).
            skipDiscovery: true,
            authorizationEndpoint: discovery.authorization_endpoint,
            tokenEndpoint: discovery.token_endpoint,
            jwksEndpoint: discovery.jwks_uri,
            userInfoEndpoint: discovery.userinfo_endpoint,
            // Who they are, nothing more: no refresh tokens from their provider.
            scopes: ["openid", "email", "profile"],
            pkce: true,
          },
        },
      });
      const token = (result as { domainVerificationToken?: string }).domainVerificationToken ?? "";
      return Response.json({
        message: "Linked. One step left: add this DNS TXT record, then press 'check DNS'.",
        callbackUrl: callbackUrlFor(providerId),
        dnsRecord: { type: "TXT", name: dnsRecordName(providerId, input.domain), value: token },
      });
    }

    const provider = await providerOf(companyId);
    if (!provider) return fail(404, "Link an identity provider first.");

    if (action === "dns") {
      const { domainVerificationToken } = await auth.api.requestDomainVerification({ headers: request.headers, body: { providerId } });
      return Response.json({
        message: "Add this TXT record at your DNS host. It can take a few minutes to show up.",
        dnsRecord: { type: "TXT", name: dnsRecordName(providerId, provider.domain), value: domainVerificationToken },
      });
    }

    if (action === "verify") {
      await auth.api.verifyDomain({ headers: request.headers, body: { providerId } });
      // This company proved it owns the domain, so any other company's
      // unproved claim on it goes. Otherwise a stranger who linked the same
      // domain first could catch this company's staff sign-ins (Better Auth
      // finds the provider by the email's domain).
      await env.AUTH_DB.prepare("DELETE FROM ssoProvider WHERE domain = ? AND providerId <> ? AND (domainVerified IS NULL OR domainVerified = 0)")
        .bind(provider.domain, providerId)
        .run();
      return Response.json({ message: "Domain verified. Your staff can now sign in with your company." });
    }
  } catch (error) {
    // Better Auth's own refusals (not an admin, record not found yet, ...).
    const message = (error as { body?: { message?: string } }).body?.message ?? (error as Error).message;
    return fail(400, message || "That didn't work. Check the details and try again.");
  }
  return fail(404, "Unknown action.");
}

// Fetches the issuer's OIDC discovery document and checks it describes that
// same issuer. Returns the document, or a message for the admin.
async function discover(issuer: string): Promise<z.infer<typeof discoveryDocument> | string> {
  const base = issuer.replace(/\/+$/, "");
  let response: Response;
  try {
    response = await fetchPublicHttps(`${base}/.well-known/openid-configuration`, { method: "GET", headers: { accept: "application/json" } });
  } catch (error) {
    return `Couldn't read the issuer's discovery document: ${(error as Error).message}`;
  }
  if (!response.ok) return `The issuer's discovery document answered HTTP ${response.status}. Check the issuer URL.`;
  const doc = discoveryDocument.safeParse(await response.json().catch(() => null));
  if (!doc.success) return "The issuer's discovery document is missing endpoints, or they aren't https.";
  // A document that names a different issuer could make us trust another
  // provider's tokens.
  if (doc.data.issuer.replace(/\/+$/, "") !== base) return `The discovery document is for a different issuer (${doc.data.issuer}).`;
  return doc.data;
}

function fail(status: number, message: string): Response {
  return Response.json({ message }, { status });
}
