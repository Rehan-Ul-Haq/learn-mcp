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
import type { BetterAuthOptions } from "better-auth";
import { createAccessControl } from "better-auth/plugins/access";
import { jwt } from "better-auth/plugins/jwt";
import { organization } from "better-auth/plugins/organization";
import { adminAc, defaultStatements, memberAc } from "better-auth/plugins/organization/access";

type McpOptions = Parameters<typeof mcp>[0];

export interface AuthSettings {
  // The Worker's own origin, e.g. https://learn-mcp-step-04.<you>.workers.dev.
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

// The organization plugin adds about 30 HTTP endpoints under
// /api/auth/organization/ (list members, invite, change roles, remove people
// and more), each with its own access rules. For example, list-members
// answers any member, not only admins. Company data must be reachable only
// through our MCP tools, where the rules are ours (src/tools/), so every one
// of those endpoints is turned off except this allow-list.
//
// The list of what to turn off is built from the plugin's own endpoints, so
// an endpoint added by a future Better Auth version is off until we allow it.
// Turning a path off only affects HTTP requests: our server code still calls
// auth.api.createOrganization directly to make a user's personal company.
const ORGANIZATION_PATHS_ALLOWED = new Set([
  // The company picker (/select-company) sets the company to connect with.
  "/organization/set-active",
]);
export const ORGANIZATION_PATHS_DISABLED = Object.values(companiesPlugin.endpoints)
  .map((endpoint) => endpoint.path)
  .filter((path) => !ORGANIZATION_PATHS_ALLOWED.has(path));

export function authOptions(settings: AuthSettings, companies?: CompanyRules) {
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
    // - the organization endpoints our pages don't use (see above).
    disabledPaths: ["/token", ...ORGANIZATION_PATHS_DISABLED],

    // Runs after Better Auth writes a row. Here: give every user a company,
    // and pick the company a new session starts in.
    databaseHooks: companies?.databaseHooks,

    plugins: [
      // Signs access tokens as JWTs (RFC 9068). Keys are stored in D1
      // (encrypted with the secret), and the public half is published at
      // /api/auth/jwks, so the token check needs no database lookup.
      jwt({ disableSettingJwtHeader: true }),

      // Makes Better Auth the OAuth 2.1 authorization server for our MCP
      // endpoint. It binds tokens to `resource` and serves the discovery
      // documents: /.well-known/oauth-protected-resource (RFC 9728) and the
      // authorization server metadata (RFC 8414).
      mcp({
        resource: settings.resource,
        // Where the authorize step sends someone who isn't signed in yet.
        loginPage: "/sign-in",
        // Where they approve (or deny) the AI app's access.
        consentPage: "/consent",
        // Only the user-facing flows. client_credentials (a machine acting
        // as itself, with no person behind it) is left out: every token must
        // belong to a signed-in user in a company.
        grantTypes: ["authorization_code", "refresh_token"],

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
      } satisfies McpOptions),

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

      companiesPlugin,
    ],
  } satisfies BetterAuthOptions;
}
