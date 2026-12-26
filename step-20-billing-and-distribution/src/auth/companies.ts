// Every user belongs to at least one company (a tenant), and every access
// token carries exactly one company: the one the user chose when they
// connected. These rules make that true. They plug into Better Auth through
// options.ts.
//
// The lookups are plain SQL on Better Auth's own tables in D1 (member,
// organization, user), so you can read exactly what is checked.

import { APIError } from "better-auth/api";
import type { CompanyRules } from "./options";
import { hasHiddenCharacters } from "../security/untrusted";

// The access-token claim that carries the company ID. Tools read the company
// only from this verified claim, never from a tool argument (step 5 wires it).
export const ORG_CLAIM = "org_id";

export interface Company {
  id: string;
  name: string;
  role: string;
}

// Creates a company with the user as its admin. auth.ts passes in Better
// Auth's own createOrganization, so the organization plugin's checks and
// hooks still run.
export type CreateCompany = (input: { userId: string; name: string; slug: string }) => Promise<void>;

export async function listCompanies(db: D1Database, userId: string): Promise<Company[]> {
  const { results } = await db
    .prepare(
      `SELECT o.id, o.name, m.role
         FROM member m JOIN organization o ON o.id = m.organizationId
        WHERE m.userId = ?
        ORDER BY m.createdAt`,
    )
    .bind(userId)
    .all<Company>();
  return results;
}

export async function isMember(db: D1Database, userId: string, orgId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first();
  return row !== null;
}

// The company a connection should use: the session's active company if the
// user still belongs to it, otherwise their only company if they have exactly
// one. null means they must choose (or have no company at all).
export async function effectiveCompany(db: D1Database, userId: string, active: unknown): Promise<string | null> {
  if (typeof active === "string" && (await isMember(db, userId, active))) return active;
  const companies = await listCompanies(db, userId);
  return companies.length === 1 ? companies[0].id : null;
}

// The company whose identity provider this user signs in with, or null if they
// use a password. SSO users are company staff: they get their company from the
// provider, never a personal one. An account has one way to sign in (SSO is
// never linked to a password account), so this holds for all their sessions.
async function ssoCompany(db: D1Database, userId: string): Promise<string | null> {
  return db
    .prepare("SELECT p.organizationId FROM account a JOIN ssoProvider p ON p.providerId = a.providerId WHERE a.userId = ? LIMIT 1")
    .bind(userId)
    .first<string>("organizationId");
}

export function companyRules(db: D1Database, createCompany: CreateCompany): CompanyRules {
  // The company a new session starts in. Staff who sign in through their
  // company's SSO land in that company, unless an admin removed them from it.
  // Everyone else starts in their first company, after creating their personal one if they have none yet (their first sign-in).
  // SSO staff get no personal company: the SSO sign-in adds them to their
  // employer's company a moment after this runs (provisionSsoUser below), and
  // effectiveCompany() then picks it up.
  async function startingCompany(userId: string): Promise<string | null> {
    const existing = await listCompanies(db, userId);
    const viaSso = await ssoCompany(db, userId);
    if (existing.length > 0) return (existing.find((company) => company.id === viaSso) ?? existing[0]).id;
    if (viaSso) return null;

    const user = await db.prepare("SELECT name, email FROM user WHERE id = ?").bind(userId).first<{ name: string; email: string }>();
    await createCompany({
      userId,
      name: `${user?.name || user?.email || "My"}'s company`,
      // Slugs must be unique across all companies; the user ID already is.
      slug: `personal-${userId.toLowerCase()}`,
    });
    const created = await listCompanies(db, userId);
    if (created.length === 0) throw new APIError("INTERNAL_SERVER_ERROR", { message: "Could not create a company for this user" });
    return created[0].id;
  }

  return {
    databaseHooks: {
      // Step 16 (SECURITY.md R1): a display name is typed by whoever signs up,
      // and an admin's model reads it (list_company_members), so it is short,
      // plain text with no hidden characters, on sign-up and on any change.
      user: {
        create: { before: async (user) => ({ data: { ...user, name: checkedName(user.name) } }) },
        update: { before: async (user) => (user.name === undefined ? { data: user } : { data: { ...user, name: checkedName(user.name) } }) },
      },
      session: {
        create: {
          // Runs on every sign-in (and sign-up, which signs the user in),
          // before the session row is written.
          before: async (session) => ({
            data: { ...session, activeOrganizationId: await startingCompany(session.userId) },
          }),
        },
      },
    },

    // Runs during the authorize step, after sign-in and before consent.
    postLogin: {
      page: "/select-company",
      // true: send the user to the company picker first.
      shouldRedirect: async ({ user, session, isContinuation }) => {
        // No usable company (none, or several and none chosen): they must pick.
        if ((await effectiveCompany(db, user.id, session.activeOrganizationId)) === null) return true;
        // Back from the picker with a valid company: carry on to consent.
        if (isContinuation) return false;
        // Otherwise ask only if there is a real choice to make.
        return (await listCompanies(db, user.id)).length > 1;
      },
      // The company this authorization (and its consent) belongs to. Better
      // Auth stores it with the consent and hands it to the token claims below.
      consentReferenceId: async ({ user, session }) => {
        const company = await effectiveCompany(db, user.id, session.activeOrganizationId);
        if (company === null) {
          throw new APIError("FORBIDDEN", { message: "Choose a company you belong to before connecting" });
        }
        return company;
      },
    },

    // The first time someone signs in through a company's SSO provider, add
    // them to that company as a plain member. Never as admin: being staff at
    // a company doesn't make someone an admin of its Stockroom account, so an
    // existing admin promotes them. Runs on the first sign-in only, so if an
    // admin later removes them, signing in again doesn't bring them back.
    provisionSsoUser: async ({ user, provider }) => {
      if (!provider.organizationId) return;
      await db
        .prepare(
          `INSERT INTO member (id, organizationId, userId, role, createdAt)
           SELECT ?, ?, ?, 'member', ?
            WHERE NOT EXISTS (SELECT 1 FROM member WHERE organizationId = ? AND userId = ?)`,
        )
        .bind(crypto.randomUUID(), provider.organizationId, user.id, new Date().toISOString(), provider.organizationId, user.id)
        .run();
    },

    // Seals the chosen company into every access token (including refreshed
    // ones). No company means no token.
    customAccessTokenClaims: ({ referenceId }) => {
      if (!referenceId) throw new APIError("FORBIDDEN", { message: "This authorization has no company" });
      return { [ORG_CLAIM]: referenceId };
    },
  };
}

// Step 16: the longest display name we keep, the same as the sign-in page's
// maxlength.
export const MAX_DISPLAY_NAME = 100;

// A display name as we store it: trimmed, at most MAX_DISPLAY_NAME characters,
// and refused if it carries hidden characters.
function checkedName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length > MAX_DISPLAY_NAME) {
    throw new APIError("BAD_REQUEST", { message: `Your name can be at most ${MAX_DISPLAY_NAME} characters.` });
  }
  if (hasHiddenCharacters(trimmed)) {
    throw new APIError("BAD_REQUEST", { message: "Your name contains hidden characters. Type it as plain text." });
  }
  return trimmed;
}
