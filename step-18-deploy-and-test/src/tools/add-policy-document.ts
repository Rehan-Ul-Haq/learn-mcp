import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { DatabaseError } from "../db/client";
import { forTenant } from "../db/tenant";
import { DELETE_DOCUMENT_SQL, DOCUMENT_EXISTS_SQL, INSERT_DOCUMENT_SQL, INSERT_PASSAGES_SQL } from "../search/documents";
import { embed } from "../search/embed";
import {
  DOCUMENT_ID,
  MAX_DOCUMENT_LENGTH,
  MAX_RULE_LENGTH,
  MAX_RULES,
  parsePolicyDocument,
  PolicyFormatError,
} from "../search/passages";
import { toVectorLiteral } from "../search/vectors";
import type { TenantContext } from "../tenant/context";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import { refuseUnlessAdmin } from "./admin-only";
import { embeddingErrorResult } from "./search-errors";
import { needs } from "../auth/scopes";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";
import { plainTextField } from "../security/untrusted";

// Adds a policy document to the admin's own company, or replaces the version
// it already has: split into one passage per numbered rule, embedded through
// the Worker's AI binding, and stored in one transaction. From then on
// search_sales_policy finds and cites its rules.
//
// Admins only. In order, so nothing is spent or changed for a refused call:
//   0. the per-user write limit (step 11), first of all, so even a refused
//      member's calls count and a loop of them can't run free;
//   1. the role check (a member gets 403 before anything else is read);
//   2. the document's shape and size;
//   3. embedding, before the transaction opens, so no transaction waits on
//      Workers AI, and nothing is stored unless every rule was embedded;
//   4. delete the old version and insert the new one, all or nothing.

export function registerAddPolicyDocument(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "add_policy_document",
    {
      // Step 16: the token must carry company:admin (src/auth/scopes.ts).
      scopeChallenge: needs.admin,
      title: "Add or replace a policy document",
      description:
        "Add a sales policy document to the user's company, or replace the version it already has, so " +
        "search_sales_policy can find and cite its rules. Only company admins may use this; for anyone else it " +
        "returns a 'Forbidden (403)' error, which you should explain rather than retry. The text is Markdown: a " +
        "first line \"# Title\", then the rules as a numbered list, one rule per line (\"1. ...\", \"2. ...\"). Each " +
        "numbered line becomes one searchable rule, cited by its line number in this text; other lines are kept out " +
        `of search. Limits: ${MAX_RULES} rules, ${MAX_RULE_LENGTH} characters per rule, ` +
        `${MAX_DOCUMENT_LENGTH.toLocaleString("en-US")} characters in all. Giving a document_id the company already ` +
        "has REPLACES that whole document: its old rules are deleted. Replacing one needs the user's confirmation: " +
        `${CONFIRMATION_NOTE} ` +
        "Use the user's own words for the rules: don't write or change policy yourself. " +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({
        document_id: z
          .string()
          .regex(DOCUMENT_ID, "Use lowercase letters, digits and hyphens, such as returns or credit-terms.")
          .max(64)
          .describe("A short name for the document, such as discounts or credit-terms. The same name replaces it later."),
        // A hard stop well above the real limit: a longer text is refused
        // below (parsePolicyDocument, 20,000 characters) with a clear message
        // that says nothing was saved, not here with a schema error.
        // Step 16: no hidden characters (line breaks and tabs are fine: it is Markdown).
        text: plainTextField(z.string().max(MAX_DOCUMENT_LENGTH * 5), { multiline: true })
          .describe("The whole document in Markdown: \"# Title\", then one numbered rule per line."),
        confirmation: confirmationArgument,
      }),
      outputSchema: z.object({
        document_id: z.string(),
        title: z.string(),
        rules: z.number().int().describe("How many rules were stored, each one searchable."),
        replaced: z.boolean().describe("True when an earlier version was replaced."),
        model: z.string().describe("The model the rules were embedded with."),
      }),
      // It deletes the old version of the document, and saving the same
      // document twice leaves the same result as saving it once.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ document_id, text, confirmation }, call) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      const refused = refuseUnlessAdmin(ctx, "add or replace policy documents");
      if (refused) return refused;

      let document: ReturnType<typeof parsePolicyDocument>;
      try {
        document = parsePolicyDocument(text);
      } catch (error) {
        if (!(error instanceof PolicyFormatError)) throw error;
        return { isError: true, content: [{ type: "text", text: `${error.message} Nothing was saved.` }] };
      }

      // Step 16 (SECURITY.md R2): replacing a document deletes its old rules,
      // so the person types the document's ID to confirm. A new document
      // replaces nothing and asks nothing. Asked before embedding, so a
      // refusal costs no Workers AI call.
      let existing: { title: string } | undefined;
      try {
        existing = await forTenant(ctx, async (db) => (await db.query<{ title: string }>(DOCUMENT_EXISTS_SQL, [ctx.orgId, document_id])).rows[0]);
      } catch (error) {
        if (!(error instanceof DatabaseError)) throw error;
        return { isError: true, content: [{ type: "text", text: `${error.message} Nothing was saved.` }] };
      }
      if (existing) {
        const confirmed = await confirmAction(
          ctx,
          {
            tool: "add_policy_document",
            args: { document_id, text },
            action:
              `Replace the policy document "${existing.title}" (${document_id}) with "${document.title}", ${document.rules.length} rule(s). ` +
              "Every rule of the current version is deleted and can no longer be cited.",
            typeThis: document_id,
          },
          call,
          confirmation,
        );
        if (!confirmed.confirmed) return confirmed.result;
      }

      let model: string;
      let vectors: number[][];
      try {
        ({ model, vectors } = await embed(document.rules.map((rule) => rule.content)));
      } catch (error) {
        return embeddingErrorResult(error, "document");
      }

      try {
        const replaced = await forTenant(ctx, async (db) => {
          const deleted = await db.query(DELETE_DOCUMENT_SQL, [ctx.orgId, document_id]);
          await db.query(INSERT_DOCUMENT_SQL, [ctx.orgId, document_id, document.title, `${document_id}.md (added with add_policy_document)`]);
          await db.query(INSERT_PASSAGES_SQL, [
            ctx.orgId,
            document_id,
            document.rules.map((rule) => rule.line),
            document.rules.map((rule) => rule.content),
            vectors.map(toVectorLiteral),
            model,
          ]);
          return (deleted.rowCount ?? 0) > 0;
        }, { write: true });

        const rules = document.rules.length;
        return {
          content: [
            {
              type: "text",
              text:
                `Saved "${document.title}" (${document_id}): ${rules} rule(s), each searchable with search_sales_policy` +
                (replaced ? ". It replaced the previous version, whose rules are gone." : "."),
            },
          ],
          structuredContent: { document_id, title: document.title, rules, replaced, model },
        };
      } catch (error) {
        // The transaction was rolled back: the old version, if any, is still there.
        if (!(error instanceof DatabaseError)) throw error;
        return { isError: true, content: [{ type: "text", text: `${error.message} Nothing was saved.` }] };
      }
    },
  );
}
