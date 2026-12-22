import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { databaseErrorResult } from "../sales/format";
import type { TenantContext } from "../tenant/context";
import { MAX_STEP, MAX_STEPS, MAX_TERMS, playbookShape, updatePlaybook } from "../tenant/playbook";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import { refuseUnlessAdmin } from "./admin-only";
import { needs } from "../auth/scopes";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";
import { plainTextField } from "../security/untrusted";

// Admins set their company's playbook: the values the company-playbook skill
// is built from (src/skills/playbook.ts). The values are stored as plain data
// and shown to the model only as quoted data, so the limits here are tight:
// a target, one short paragraph of terms and a few short steps.
//
// It replaces the whole playbook at once, so the stored values are always
// exactly the last ones an admin confirmed. It takes no company or user ID:
// the company is the one the admin signed in to (the tenant context).
//
// It starts with the per-user write limit (step 11), before the admin check,
// so even a refused member's calls count and nothing runs unmetered.
export function registerUpdateCompanyPlaybook(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "update_company_playbook",
    {
      // Step 16: the token must carry company:admin (src/auth/scopes.ts).
      scopeChallenge: needs.admin,
      title: "Change company playbook",
      description:
        "Replace the company's sales playbook: its monthly revenue target, its product terms and the steps for signing off a " +
        "monthly review. Every member then gets these values in the company-playbook skill. Give all three fields: values you " +
        "leave out are not kept. Only company admins may use this; for anyone else it returns a 'Forbidden (403)' error, " +
        "which you should explain rather than retry. It changes the playbook for everyone in the company. " +
        `${CONFIRMATION_NOTE} ` +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z.strictObject({
        monthly_target: playbookShape.shape.monthly_target.describe(
          "The revenue the company aims for each month, in Pakistani rupees, from 0 (no target) to 9,999,999,999.",
        ),
        // Step 16: no hidden characters; line breaks are fine here (they are
        // turned into one line when saved, src/tenant/playbook.ts).
        product_terms: plainTextField(z.string().trim().max(MAX_TERMS), { multiline: true })
          .describe(`The company's product terms in plain words, up to ${MAX_TERMS} characters. Empty for none.`),
        signoff_steps: z
          .array(plainTextField(z.string().trim().min(1).max(MAX_STEP)))
          .max(MAX_STEPS)
          .describe(`The steps for signing off a monthly review, in order: up to ${MAX_STEPS}, each up to ${MAX_STEP} characters.`),
        confirmation: confirmationArgument,
      }),
      outputSchema: playbookShape,
      // It overwrites the old playbook, and doing it twice changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation, ...input }, call) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      const refused = refuseUnlessAdmin(ctx, "change the company playbook");
      if (refused) return refused;
      // Step 16 (SECURITY.md R2): the whole playbook is replaced; the person types REPLACE.
      const confirmed = await confirmAction(
        ctx,
        {
          tool: "update_company_playbook",
          args: input,
          action:
            `Replace your company's playbook for everyone: monthly target Rs ${input.monthly_target}, ` +
            `${input.product_terms ? `${input.product_terms.length} characters of product terms` : "no product terms"}, ` +
            `${input.signoff_steps.length} sign-off step(s). The current playbook is overwritten.`,
          typeThis: "REPLACE",
        },
        call,
        confirmation,
      );
      if (!confirmed.confirmed) return confirmed.result;
      try {
        const playbook = await updatePlaybook(ctx, input);
        const steps = playbook.signoff_steps.length;
        const text =
          `Playbook saved. Monthly target: Rs ${playbook.monthly_target}. Product terms: ` +
          `${playbook.product_terms ? `${playbook.product_terms.length} characters` : "none"}. Sign-off steps: ${steps}. ` +
          "Members see the new values the next time their app loads the company-playbook skill; it may ask them to approve it again.";
        return { content: [{ type: "text", text }], structuredContent: { ...playbook } };
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}
