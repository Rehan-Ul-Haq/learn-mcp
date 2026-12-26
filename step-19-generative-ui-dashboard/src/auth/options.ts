// Better Auth's settings, in one place.
//
// Two callers build an auth instance from this function:
// - the Worker (src/auth/auth.ts), which adds the D1 database and the
//   company rules (src/auth/companies.ts), and
// - auth.cli.ts, which the Better Auth CLI loads to generate the SQL schema.
// The plugins listed here decide which tables exist, so keeping one list
// means the schema in migrations/ can never drift from the running config.
// After changing a plugin, generate a new migration (see auth.cli.ts).

import { cimd, type CimdOptions } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { sso } from "@better-auth/sso";
import type { BetterAuthOptions } from "better-auth";
import { createAccessControl } from "better-auth/plugins/access";
import { jwt } from "better-auth/plugins/jwt";
import { organization } from "better-auth/plugins/organization";
import { adminAc, defaultStatements, memberAc } from "better-auth/plugins/organization/access";
import { STOCKROOM_SCOPES } from "./scopes";

type McpOptions = Parameters<typeof mcp>[0];
type SsoOptions = NonNullable<Parameters<typeof sso>[0]>;

export interface AuthSettings {
  // The Worker's own origin, e.g. https://learn-mcp-step-19.<you>.workers.dev.
  baseURL: string;
  // Signs sessions and encrypts the JWT signing keys stored in D1.
  // A Worker secret in production, .dev.vars locally; never in code.
  secret: string;
  // The canonical URL of our MCP endpoint (<baseURL>/mcp). Every access token
  // is audience-bound to it (RFC 8707), so a token minted for another server
  // is refused here, and ours is refused there.
  resource: string;
  // How the CIMD plugin fetches a client's metadata document. Better Auth only
  // ships a Node transport, so the Worker supplies its own (cimd-fetch.ts).
  fetchClientMetadataResource: CimdOptions["fetchClientMetadataResource"];
}

// The rules that tie a sign-in to a company. They read and write D1, so only
// the Worker supplies them (src/auth/companies.ts); the CLI doesn't need them,
// because they don't change the schema.
export interface CompanyRules {
  databaseHooks: NonNullable<BetterAuthOptions["databaseHooks"]>;
  postLogin: NonNullable<McpOptions["postLogin"]>;
  customAccessTokenClaims: NonNullable<McpOptions["customAccessTokenClaims"]>;
  // Adds someone who signs in through a company's SSO for the first time to
  // that company, as a member.
  provisionSsoUser: NonNullable<SsoOptions["provisionUser"]>;
}

// Stockroom has two roles inside a company: admin and member. Better Auth's
// organization plugin defaults to owner/admin/member; we keep just two, so the
// rules a learner reads in the tools are the whole story.
const ac = createAccessControl(defaultStatements);
const roles = {
  admin: ac.newRole({ ...adminAc.statements }),
  member: ac.newRole({ ...memberAc.statements }),
};

// Companies (tenants), their members and each member's role.
const companiesPlugin = organization({
  ac,
  roles,
  // Whoever creates a company is its admin.
  creatorRole: "admin",
});

// Plugins add many more HTTP endpoints than we use, each with its own access
// rules. We keep only the ones our pages and the OAuth flow need, and turn the
// rest off (they answer 404). The list of what to turn off is built from each
// plugin's own endpoints, so an endpoint added by a future Better Auth version
// is off until we allow it. Turning a path off only affects HTTP requests:
// server code can still call auth.api directly.
function pathsToTurnOff(plugin: { endpoints: Record<string, { path?: string }> }, prefix: string, allowed: string[]) {
  return Object.values(plugin.endpoints)
    .map((endpoint) => endpoint.path)
    // Server-only endpoints have no HTTP path at all; skip them.
    .filter((path): path is string => typeof path === "string" && path.startsWith(prefix) && !allowed.includes(path));
}

// The organization plugin adds about 30 endpoints under /organization/ (list
// members, invite, change roles, remove people and more). For example,
// list-members answers any member, not only admins. Company data must be
// reachable only through our MCP tools, where the rules are ours (src/tools/).
// Our server code still calls auth.api.createOrganization directly to make a
// user's personal company.
export const ORGANIZATION_PATHS_DISABLED = pathsToTurnOff(companiesPlugin, "/organization/", [
  // The company picker (/select-company) sets the company to connect with.
  "/organization/set-active",
  // The /accept-invite page. Better Auth checks that the invitation is open and
  // was made for the signed-in person's email.
  "/organization/accept-invitation",
]);

// The OAuth endpoints an AI app and our pages actually use. The rest (any
// signed-in user creating, listing or editing OAuth clients, managing
// consents, token introspection, single logout) aren't used by Claude,
// ChatGPT or our pages, so they are turned off.
const OAUTH_PATHS_ALLOWED = [
  "/oauth2/authorize", // the AI app sends the user here to sign in
  "/oauth2/consent", // our consent page posts Allow or Deny
  "/oauth2/continue", // our company picker carries on with the flow
  "/oauth2/token", // the AI app swaps the code (or a refresh token) for tokens
  "/oauth2/register", // Dynamic Client Registration, the fallback
  "/oauth2/revoke", // the AI app gives up a token when you disconnect
  "/oauth2/userinfo", // OpenID Connect: who signed in (needs the openid scope)
];

export function authOptions(settings: AuthSettings, companies?: CompanyRules) {
  // Makes Better Auth the OAuth 2.1 authorization server for our MCP
  // endpoint. It binds tokens to `resource` and serves the discovery
  // documents: /.well-known/oauth-protected-resource (RFC 9728) and the
  // authorization server metadata (RFC 8414).
  const oauthPlugin = mcp({
    resource: settings.resource,
    // Where the authorize step sends someone who isn't signed in yet.
    loginPage: "/sign-in",
    // Someone this browser already knows is asked whether to go on as that
    // person. Without this, a second AI app would silently connect as whoever
    // signed in last, with no way to choose another account.
    selectAccount: { page: "/select-account", shouldRedirect: () => true },
    // Where they approve (or deny) the AI app's access.
    consentPage: "/consent",
    // Only the user-facing flows. client_credentials (a machine acting
    // as itself, with no person behind it) is left out: every token must
    // belong to a signed-in user in a company.
    grantTypes: ["authorization_code", "refresh_token"],

    // Step 16: the scopes an app may ask for. The first four are OpenID's
    // (who you are, and a refresh token); the last three are Stockroom's own
    // (src/auth/scopes.ts), each checked before a tool or method runs. They
    // also appear in /.well-known/oauth-protected-resource as scopes_supported,
    // which is how Claude and ChatGPT learn what to ask for.
    scopes: ["openid", "profile", "email", "offline_access", ...STOCKROOM_SCOPES],
    // Step 16: access tokens last 15 minutes, not the default hour. They are
    // checked against our signing keys with no database lookup, so a token
    // keeps working until it expires even after the app is disconnected
    // (SECURITY.md R10). The app swaps its refresh token for a new access
    // token without asking the person again.
    accessTokenExpiresIn: 15 * 60,

    // Dynamic Client Registration (RFC 7591), kept only as the fallback
    // the 2026-07-28 spec still allows. Clients that support Client ID
    // Metadata Documents (below) use those instead and never register.
    allowDynamicClientRegistration: true,
    // Registration needs no sign-in, because the AI app registers before
    // anyone has signed in. That is safe enough because a registered
    // client still can't get a token without a user signing in and
    // consenting, PKCE is required (clientRegistrationRequirePKCE
    // defaults to true), and its tokens only work for our resource
    // (mcp() sets that for every new client).
    allowUnauthenticatedClientRegistration: true,
    // Lets a desktop or command-line client register a loopback redirect
    // (http://127.0.0.1:<port>/...) as a "native" app, while web clients
    // like claude.ai register HTTPS redirects as "web" apps.
    clientRegistrationDefaultApplicationType: "infer",

    // When signing in for an AI app, a user who belongs to more than one
    // company picks one; the chosen company is sealed into the token.
    postLogin: companies?.postLogin,
    customAccessTokenClaims: companies?.customAccessTokenClaims,
  } satisfies McpOptions);

  return {
    // Better Auth builds every URL it publishes (issuer, endpoints, metadata)
    // from these two. Its routes live under <baseURL>/api/auth.
    baseURL: settings.baseURL,
    basePath: "/api/auth",
    secret: settings.secret,

    // How a person proves who they are on our sign-in page. SSO (OIDC or SAML)
    // can be added later with @better-auth/sso without changing anything else.
    emailAndPassword: { enabled: true },

    // HTTP paths that answer 404:
    // - /token: the OAuth token endpoint lives under /oauth2/token. Better
    //   Auth's unrelated session-to-JWT endpoint is turned off so there is only
    //   one way to get a token: the OAuth flow.
    // - the organization and OAuth endpoints we don't use (see above).
    disabledPaths: ["/token", ...ORGANIZATION_PATHS_DISABLED, ...pathsToTurnOff(oauthPlugin, "/oauth2/", OAUTH_PATHS_ALLOWED)],

    // Limits how often one IP address may call each endpoint, so nobody can
    // guess passwords or flood client registration. Better Auth only turns
    // this on by itself when NODE_ENV is "production", which a Worker doesn't
    // set, so it is switched on here explicitly.
    rateLimit: {
      enabled: true,
      // Counters live in D1 (the rateLimit table, migration 0002), shared by
      // every copy of the Worker. The default, "memory", would give each copy
      // its own counters, so an attacker spread across copies would barely be
      // slowed down. The IP comes from Cloudflare's cf-connecting-ip header
      // (auth.ts), which a visitor can't set themselves.
      storage: "database",
      // Everything else: 100 requests per 10 seconds per IP and endpoint.
      customRules: {
        "/sign-in/email": { window: 60, max: 5 }, // 5 password tries a minute
        "/sign-up/email": { window: 60, max: 5 },
        "/oauth2/register": { window: 60, max: 10 }, // each one writes a row
      },
    },

    // Runs after Better Auth writes a row. Here: give every user a company,
    // and pick the company a new session starts in.
    databaseHooks: companies?.databaseHooks,

    plugins: [
      // Signs access tokens as JWTs (RFC 9068). Keys are stored in D1
      // (encrypted with the secret), and the public half is published at
      // /api/auth/jwks, so the token check needs no database lookup.
      jwt({
        disableSettingJwtHeader: true,
        // Step 16 (SECURITY.md R14): a new signing key every 30 days, the old
        // one still published for 7 more, so a token signed just before the
        // change still verifies (tokens last 15 minutes). A leaked signing key
        // is then useful for 30 days at most. Both are in seconds.
        jwks: { rotationInterval: 30 * 24 * 60 * 60, gracePeriod: 7 * 24 * 60 * 60 },
      }),

      // The OAuth 2.1 authorization server for our MCP endpoint (built above).
      oauthPlugin,

      // Client ID Metadata Documents: an AI client's ID is an HTTPS URL that
      // describes it (name, redirect URIs). Better Auth fetches and checks the
      // document when the client first shows up, so there is no registration
      // step. This also makes the metadata advertise
      // client_id_metadata_document_supported: true.
      cimd({
        fetchClientMetadataResource: settings.fetchClientMetadataResource,
        // Validate documents by the MCP 2026-07-28 rules: client_name and at
        // least one redirect URI are required.
        metadataProfile: "mcp-2026-07-28",
      }),

      // Companies (tenants) and their two roles (built above).
      companiesPlugin,

      // Single sign-on: a company links its own identity provider (Okta,
      // Microsoft Entra ID, Google Workspace, ...) and its staff sign in with
      // their work accounts. The identity provider only proves WHO the person
      // is. We still issue the token the AI app holds, and our own tables
      // still decide which company they are in and what their role is.
      // Admins register a provider on /sso-setup (src/auth/sso-setup.ts).
      sso({
        // A provider can sign people in only after the company proves it owns
        // the email domain, with a DNS TXT record. Without this, anyone could
        // register "gmail.com" and sign in as other people.
        domainVerification: { enabled: true },
        // The plugin would add each person to the provider's company on EVERY
        // sign-in, so someone an admin removed would quietly come back next
        // time. We add them ourselves on their FIRST sign-in only
        // (provisionUser below), so a removal in Stockroom sticks. To stop
        // someone signing in at all, the company removes them in its
        // identity provider.
        organizationProvisioning: { disabled: true },
        provisionUser: companies?.provisionSsoUser,
        // Registration happens only through our own /sso-setup page, which
        // checks the caller is an admin of the company first. This is just a
        // backstop on how many providers one admin can create.
        providersLimit: 5,
      }),
    ],
  } satisfies BetterAuthOptions;
}
