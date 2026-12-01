// Better Auth's settings, in one place.
//
// Two callers build an auth instance from this function:
// - the Worker, which adds the D1 database (`database: env.AUTH_DB`), and
// - auth.cli.ts, which the Better Auth CLI loads to generate the SQL schema.
// The plugins listed here decide which tables exist, so keeping one list
// means the schema in migrations/ can never drift from the running config.
// After changing a plugin, regenerate the schema (see auth.cli.ts).

import { cimd, type CimdOptions } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthOptions } from "better-auth";
import { createAccessControl } from "better-auth/plugins/access";
import { jwt } from "better-auth/plugins/jwt";
import { organization } from "better-auth/plugins/organization";
import { adminAc, defaultStatements, memberAc } from "better-auth/plugins/organization/access";

export interface AuthSettings {
  // The Worker's own origin, e.g. https://learn-mcp-step-04.<you>.workers.dev.
  // It is also the issuer (iss) of every access token.
  baseURL: string;
  // Signs sessions and encrypts the JWT signing keys stored in D1.
  // A Worker secret in production, .dev.vars locally; never in code.
  secret: string;
  // The canonical URL of our MCP endpoint (<baseURL>/mcp). Every access token
  // is audience-bound to it (RFC 8707), so a token minted for another server
  // is refused here, and ours is refused there.
  resource: string;
  // How the CIMD plugin fetches a client's metadata document. Better Auth only
  // ships a Node transport, so the Worker supplies its own (prompt 4).
  fetchClientMetadataResource: CimdOptions["fetchClientMetadataResource"];
}

// Stockroom has two roles inside a company: admin and member. Better Auth's
// organization plugin defaults to owner/admin/member; we keep just two, so the
// rules a learner reads in the tools are the whole story.
const ac = createAccessControl(defaultStatements);
const roles = {
  admin: ac.newRole({ ...adminAc.statements }),
  member: ac.newRole({ ...memberAc.statements }),
};

export function authOptions(settings: AuthSettings) {
  return {
    baseURL: settings.baseURL,
    secret: settings.secret,
    basePath: "/api/auth",

    // How a person proves who they are on our sign-in page. SSO (OIDC or SAML)
    // can be added later with @better-auth/sso without changing anything else.
    emailAndPassword: { enabled: true },

    // The OAuth token endpoint lives under /oauth2/token. Better Auth's
    // unrelated session-to-JWT endpoint is turned off so there is only one
    // way to get a token: the OAuth flow.
    disabledPaths: ["/token"],

    plugins: [
      // Signs access tokens as JWTs (RFC 9068). Keys are stored in D1, and
      // the public half is published at /api/auth/jwks.
      jwt({ disableSettingJwtHeader: true }),

      // Makes Better Auth the OAuth 2.1 authorization server for our MCP
      // endpoint, and serves the discovery metadata clients look for.
      // Dynamic Client Registration stays off (its options are not set):
      // clients identify themselves with a metadata document instead.
      mcp({
        resource: settings.resource,
        loginPage: "/sign-in",
        consentPage: "/consent",
      }),

      // Client ID Metadata Documents: an AI client's ID is an HTTPS URL that
      // describes it (name, redirect URIs). Claude and ChatGPT both use this
      // when the server advertises it.
      cimd({
        fetchClientMetadataResource: settings.fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),

      // Companies (tenants), their members and each member's role.
      organization({
        ac,
        roles,
        // Whoever creates a company is its admin.
        creatorRole: "admin",
      }),
    ],
  } satisfies BetterAuthOptions;
}
