Live server: https://learn-mcp-step-04.sr-rehan.workers.dev/mcp
Route: FDE Hackathon
Hours: 4
Defence video: not done yet

# Step 04 notes: auth, companies, SSO

## Testing checklist and results

Live server: `https://learn-mcp-step-04.sr-rehan.workers.dev/mcp`. The pictures are from 30 December 2026. Claude was signed in as a second account, Omar, and ChatGPT as my first account. In both apps the connector is named `sr-rehan-5`, but it is this step's server. The sign-in page is in `claude-2.png`.

### Claude (claude.ai or Desktop)

| # | Test | Expected | Done | What I saw |
| --- | --- | --- | --- | --- |
| 1 | Connect | The Stockroom sign-in page, then consent with "Published by claude.ai" | ✅ | The first try stopped at sign-in: the live server had no accounts yet (my local test accounts don't exist there). After **Create account**, consent appeared |
| 2 | "Who am I signed in as?" | My email, my company, role `admin` | ☐ | |
| 3 | Save a note | `create_note` saves it under `org:<myOrg>:user:<me>:note:…` | ✅ | Saved "Send updated price list to Lahore Foods". `account: "Lahore Foods"` is the **customer** the note is about, not a login account |
| 4 | "List my notes" | Only my notes | ✅ | As Omar: only the note Omar had just saved (`claude.png`) |
| 5 | Open one note | `get_note` shows the full text | ☐ | |
| 6 | "List my company's members" | Just me, as admin | ✅ | As Omar: one member, Omar, as admin (`claude.png`, with the email hidden) |
| 7 | Delete a note | Claude asks for permission first, then deletes it | ☐ | |
| 8 | Attach a note from **+**, or use `summarize_notes` | The resource and prompt work | ☐ | |

### ChatGPT (Plugins, developer mode)

| # | Test | Expected | Done | What I saw |
| --- | --- | --- | --- | --- |
| 9 | Connect with the same URL and OAuth, signing in with the **same** account | Sign-in, then consent | ✅ | Signed in as my first account |
| 10 | Repeat tests 2–6 | The same results. "List my notes" shows the notes I saved from Claude, because notes belong to my account, not to the app | Partly | "List my notes" showed the note I saved from Claude on 1 December (`chatgpt.png`). I didn't repeat the other tests there |

### Isolation (second account)

| # | Test | Expected | Done | What I saw |
| --- | --- | --- | --- | --- |
| 11 | Sign up a second account (private window) | Its own personal company, as admin | ✅ | Omar has a company of his own, as admin |
| 12 | Second user: "List my notes" | None of my notes | ✅ | Omar sees only his own note, and my first account sees only mine |
| 13 | Second user: ask for my note by its ID | "No note has the ID…", the same as for an ID that doesn't exist | ☐ | |
| 14 | Second user: "List my company's members" | Only themselves | ✅ | Only Omar |
| 15 | Remove the connector and connect again | No consent page: my **Allow** is remembered for Claude, my account and my company | ☐ | |
| 16 | *(Optional, needs a D1 change)* Add the second user to my company as `member` | `list_company_members` gives the 403 error | ☐ | |
| 17 | *(Optional)* Remove them from my company | Their next call is refused, "not a member" | ☐ | |

### Automated

- [x] `npm test` (89 tests in 10 files) and `npm run typecheck` pass before committing

## Companies and roles in step 4

- **How a company is made today:**
  - **Sign-up:** a new user gets a personal company, as `admin`.
  - **SSO:** staff join the provider's company as `member` on their first sign-in.
  - **Anything else** (a second company, adding someone, changing a role) is done by hand in D1 for testing.
- **Why there's no invite or role tool yet:**
  - Better Auth's organization endpoints are closed. They followed the plugin's rules, not ours: any member could list everyone, and the company came from the request instead of the token.
  - Step 4 is safe because that door is closed. It just doesn't have the feature yet.
- **How step 7 adds it safely:**
  - admin-only MCP tools (`invite_member`, `remove_member`), checked like `list_company_members`, that call Better Auth server-side only after our check passes
  - inputs limited to an email and a role, never a company or user ID
  - never removing or demoting the last admin
  - a unique index on `member`
  - invites only the invited person can accept (a verified email or a single-use link)
  - confirmation before removing someone
  - cross-tenant tests

## Security review (prompt 8)

| Problem | Fix |
| --- | --- |
| A missing secret silently fell back to Better Auth's public default, because a Worker never sets `NODE_ENV=production` | `requireStrongSecret()`: the Worker refuses to run with a missing, default or short secret |
| Rate limiting was off, for the same reason | Turned on explicitly, with counters shared in D1. 5 sign-ins or sign-ups a minute per IP. Checked live: the 6th try got 429 |
| A self-registered app could call itself "Claude" on the consent page | The consent page shows the verified publisher (CIMD host) or an "unverified" warning, and where I'll be sent. Duplicate parameters and unregistered redirect URIs are refused |
| Signed-in users could reach Better Auth's OAuth client and consent admin routes | Closed. Only the routes the connect flow needs stay open |
| The token type was never checked | `/mcp` requires `typ: at+jwt` (RFC 9068) |
| Any member could list all members through `/api/auth/organization/list-members` | All organization routes closed except `set-active`, and `userId` dropped from `list_company_members` |

## Single sign-on (optional prompt 9)

### How SSO and the connector's sign-in fit together

There are two sign-ins, one inside the other:

```
Claude / ChatGPT ──OAuth 2.1 + PKCE──▶ Stockroom's auth server (Better Auth, /api/auth)
                                          │  "Sign in with your company"
                                          ▼
                                  Company identity provider (Okta, Entra ID, ...)
                                          │  OIDC: proves who the person is
                                          ▼
                       back to Stockroom: company picker → consent → OUR token
```

- **Our server stays the authorization server for the AI app.** Claude and ChatGPT never talk to the company's identity provider. They get a 401 from `/mcp`, discover our auth server, and run the same OAuth flow as before.
- **The identity provider only proves who the person is.** It's one way of signing in on our sign-in page, next to email and password.
- **We always issue our own token**, made for our `/mcp` address (audience-bound). The identity provider's token never reaches the connector, because it was made for our auth server, not for `/mcp`.
- **Our rules still decide what the person may do.** The company in the token is the one chosen when connecting. The role comes from our `member` table on every request. SSO doesn't change any tool.

### What I built

- **The plugin:** `@better-auth/sso` (1.7.29) in `src/auth/options.ts`.
- **Domain verification is on.** A provider can't sign anyone in until the company proves it owns the email domain with a DNS TXT record. Otherwise anyone could link "gmail.com".
- **Joining the company:** staff join the provider's company as members on their **first** sign-in only (`provisionSsoUser` in `src/auth/companies.ts`).
  - They're never made admin automatically.
  - If an admin removes them, signing in again doesn't bring them back. To stop someone signing in at all, the company removes them in its identity provider.
  - Staff get no personal company.
- **`/sso-setup`:** the page where a company admin links an OIDC provider (`src/auth/sso-setup.ts`).
  - Why a page and not an MCP tool: the client secret would otherwise go through the chat and the model's context.
  - It checks the caller is an admin of that company in our member table, and Better Auth checks again.
  - It fetches the issuer's discovery document with the hardened fetcher, checks that it names the same issuer, and allows one provider per company.
  - A domain another company has already verified is refused. Verifying a domain removes other companies' unverified claims on it.
- **Closed endpoints:** Better Auth's own `/api/auth/sso/*` management endpoints answer 404. Only the OIDC callback is open. Starting sign-in is `/api/auth/sign-in/sso`.
- **The sign-in page:** a "Sign in with your company (SSO)" form. During a connect flow it sends the signed `oauth_query`. Better Auth seals it into the round trip to the identity provider, so after the company's sign-in the same authorization continues to the company picker and consent.
- **Existing accounts are protected.** An existing password account with the same email is **not** linked automatically. Its email was never verified, so linking could hand someone else's account to whoever controls the identity provider. The person sees "an account with this email already exists".
- **Tests:** `test/sso.test.ts` runs the whole flow against a fake identity provider.

### Known limits

- **OIDC only.** The plugin supports SAML, but its endpoints are closed until we add a SAML form to `/sso-setup` (entry point, certificate).
- **Client secrets are stored unencrypted.** Better Auth keeps the company's client secret as plain text in D1 (`ssoProvider.oidcConfig`). It only lets someone act as our app at that identity provider; it can't sign anyone in without their work login.
- **No way to manage members yet.** New staff are members. There's no tool to invite, promote or remove anyone; it's done in D1 for now, and step 7 adds admin-only tools.
- **Not tested with a real identity provider.** SSO is covered by the automated tests (a fake identity provider). Linking a real Okta or Entra needs a domain I own for the DNS check.
- **Other limits:**
  - email verification is off
  - sign-up reveals whether an email already has an account
  - there's no unique index on `member (organizationId, userId)` yet

## Enterprise-Managed Authorization (EMA): how it differs from SSO

Sources: MCP [Enterprise-Managed Authorization](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization) and [Authorization extensions](https://modelcontextprotocol.io/extensions/auth/overview), and book lesson [20.13](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/employees-through-their-company/).

| | SSO (built above) | Enterprise-Managed Authorization |
| --- | --- | --- |
| Who decides who may use Stockroom | Each person, by clicking **Allow** on our consent page | The company's identity provider, by policy, such as "the Sales group may use Stockroom" |
| Browser flow at our server | Yes: the AI app sends the person to our `/oauth2/authorize`, our sign-in page and consent | **No.** The spec says: "Do not redirect the user to the MCP Authorization Server's authorization endpoint." |
| What our server receives | An OIDC ID token from the identity provider, at our SSO callback | An **ID-JAG** (Identity Assertion JWT Authorization Grant) from the AI app, at our token endpoint |
| Removing access | Remove the member in Stockroom, or the user in the identity provider | Revoke at the identity provider, and it applies across all AI apps. Tokens already issued work until they expire, so keep them short |
| What stays the same | Our token, audience-bound to `/mcp`, and our role check on every request | The same |

The EMA flow:
1. The person signs in to the AI app once, through the company's identity provider.
2. The AI app asks the identity provider for an ID-JAG for Stockroom (RFC 8693 token exchange, `requested_token_type=urn:ietf:params:oauth:token-type:id-jag`, `audience` = our auth server's issuer, optional `resource` = our `/mcp`). The identity provider checks company policy before issuing it.
3. The AI app sends the ID-JAG to **our** token endpoint with `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`.
4. Our server checks it and issues our own access token.

### What our auth server would need to accept an ID-JAG

1. **A list of trusted identity providers, per company.** The ID-JAG's issuer must be one we trust, and we must know which company it belongs to. The natural home is the company's verified SSO provider row: issuer, published key set (JWKS) URL and company.
2. **The JWT-bearer grant at `/api/auth/oauth2/token`,** advertised in our metadata (`grant_types_supported`) and declared as the `io.modelcontextprotocol/enterprise-managed-authorization` extension.
3. **Validate the ID-JAG:**
   - **Signature** against the identity provider's published keys (JWKS), fetched with the hardened fetcher.
   - **`iss`** is a trusted identity provider.
   - **`aud`** is our auth server's issuer (`https://learn-mcp-step-04.sr-rehan.workers.dev/api/auth`).
   - **`exp`** hasn't passed, and `iat` is recent.
   - From the IETF draft (not yet checked against the MCP spec text):
     - the header `typ` is the ID-JAG type
     - its `client_id` matches the AI app calling us
     - its `resource`, if present, is our `/mcp`
     - its `jti` hasn't been seen before (replay protection, stored in D1 like DPoP proofs)
4. **Map it to a user and a company:**
   - Use **issuer + `sub`** as the stable key: the same `account` row SSO creates (provider ID + subject).
   - Use **`email` only to find an account created before EMA was set up**, and only when that email's domain is the company's **verified** domain. An email alone must never open someone else's records.
   - The company comes from the identity provider's company link, never from a claim the AI app could choose.
   - The person must still be a member in our `member` table (first-time staff provisioned as members, as with SSO). The role still comes from that table.
5. **Issue our own token:**
   - the usual access token, audience-bound to `/mcp`
   - `org_id` = that company
   - short-lived, so revoking at the identity provider takes effect quickly
   - no consent screen, because the company's policy decision replaces the click

### Does Better Auth support it? Not yet, so it isn't built

Checked on 2026-12-01, with Better Auth 1.7.29:
- **No built-in JWT-bearer grant.** The installed `@better-auth/oauth-provider` / `@better-auth/mcp` code has no ID-JAG or JWT-bearer grant. RFC 7523 appears only as `private_key_jwt`, which is client authentication, not a grant.
- **The docs agree.** The OAuth provider docs say token exchange (RFC 8693) and other grants can only be added "through extensions"; none is built in for ID-JAG, and its SSO, MCP and OAuth provider pages don't mention ID-JAG or Enterprise-Managed Authorization.
- **So I didn't build it.** As the prompt says, build it only once Better Auth supports it. Writing our own grant handler on top of Better Auth would mean owning security-critical token code ourselves.
- **Who supports it today:** the MCP page lists identity providers that support EMA (Okta, Ping, Descope and others). Cloudflare's `workers-oauth-provider` (0.7.0+) has it as an experimental option. Per the book, Claude supports it through Okta only so far.

## Practice

Practice: not done yet

## Reflection

- What I learned: I learned to add authentication. Different accounts have different roles, and the data is kept separate by organization, so a user of one company can't see the data of another. The accounts and sign-in data are kept in a Cloudflare D1 database.
- What was hard, and how I got past it: Implementing Better Auth was a little hard, for the sign-in and sign-up pages. I got past it with the help of Claude.
- What I will learn next on my own: Row-level security.
