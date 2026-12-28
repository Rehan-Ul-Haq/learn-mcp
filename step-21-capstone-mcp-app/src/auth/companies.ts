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
// only from this verified claim, never from a tool argument.
export const ORG_CLAIM = "org_id";

export interface Company {
  id: string;
  name: string;
  role: string;
}

// Creates a company with the user as its manager. auth.ts passes in Better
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

export function companyRules(db: D1Database, createCompany: CreateCompany): CompanyRules {
  // The company a new session starts in: the person's first one. A new account
  // gets the company named on the sign-up form, with that person as its manager.
  // null means they have none: they were invited and haven't joined yet, or were
  // removed from the one they had. Nobody is given a company they didn't name.
  async function startingCompany(userId: string, name: string | null): Promise<string | null> {
    const existing = await listCompanies(db, userId);
    if (existing.length > 0) return existing[0].id;
    if (name === null) return null;

    // Slugs must be unique across all companies; the user ID already is.
    await createCompany({ userId, name, slug: `company-${userId.toLowerCase()}` });
    const created = await listCompanies(db, userId);
    if (created.length === 0) throw new APIError("INTERNAL_SERVER_ERROR", { message: "Could not create a company for this user" });
    return created[0].id;
  }

  // Only somebody with an open invitation may sign up without naming a company.
  async function requireInvitation(email: string): Promise<void> {
    const invited = await db
      .prepare("SELECT 1 FROM invitation WHERE email = ? AND status = 'pending' AND expiresAt > ?")
      .bind(email.toLowerCase(), new Date().toISOString())
      .first();
    if (invited) return;
    throw new APIError("BAD_REQUEST", {
      message:
        "Enter your company's name. If you were invited to a company, your invitation is no longer open or was made for another email address: ask for a new one.",
    });
  }

  return {
    databaseHooks: {
      // A display name is typed by whoever signs up, and a manager's model
      // reads it (list_company_members), so it is short, plain text with no
      // hidden characters, on sign-up and on any change. The company's name is
      // checked here too, before the account exists, so a refused sign-up leaves
      // nothing behind.
      user: {
        create: {
          before: async (user, call) => {
            const name = checkedName(user.name);
            if (companyNameIn(call) === null) await requireInvitation(user.email);
            return { data: { ...user, name } };
          },
        },
        update: { before: async (user) => (user.name === undefined ? { data: user } : { data: { ...user, name: checkedName(user.name) } }) },
      },
      session: {
        create: {
          // Runs on every sign-in (and sign-up, which signs the user in),
          // before the session row is written.
          before: async (session, call) => ({
            data: { ...session, activeOrganizationId: await startingCompany(session.userId, companyNameIn(call)) },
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

    // Seals the chosen company into every access token (including refreshed
    // ones). No company means no token.
    customAccessTokenClaims: ({ referenceId }) => {
      if (!referenceId) throw new APIError("FORBIDDEN", { message: "This authorization has no company" });
      return { [ORG_CLAIM]: referenceId };
    },
  };
}

// The longest name we keep, for a person or a company. The sign-in page's
// fields have the same maxlength.
export const MAX_NAME = 100;

// The company's name from the sign-up form, or null if none was given. Only
// sign-up may name one: on any other request the field means nothing.
function companyNameIn(call: { path?: string; body?: unknown } | null): string | null {
  if (call?.path !== "/sign-up/email") return null;
  const name = (call.body as { companyName?: unknown } | undefined)?.companyName;
  if (typeof name !== "string" || name.trim() === "") return null;
  return checkedName(name, "Your company's name");
}

// A name as we store it: trimmed, at most MAX_NAME characters, and refused if
// it carries hidden characters.
function checkedName(name: string, what = "Your name"): string {
  const trimmed = name.trim();
  if (trimmed.length > MAX_NAME) {
    throw new APIError("BAD_REQUEST", { message: `${what} can be at most ${MAX_NAME} characters.` });
  }
  if (hasHiddenCharacters(trimmed)) {
    throw new APIError("BAD_REQUEST", { message: `${what} contains hidden characters. Type it as plain text.` });
  }
  return trimmed;
}
