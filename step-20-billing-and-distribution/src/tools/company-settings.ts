import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { databaseErrorResult } from "../sales/format";
import type { TenantContext } from "../tenant/context";
import { getPlaybook, playbookShape } from "../tenant/playbook";
import { type CompanySettings, getSettings, settingsShape, updateSettings } from "../tenant/settings";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import { refuseUnlessAdmin } from "./admin-only";
import { needs } from "../auth/scopes";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const fields = {
  currency: settingsShape.shape.currency.describe("Three-letter currency code, such as PKR or USD."),
  fiscal_year_start_month: settingsShape.shape.fiscal_year_start_month.describe("Month the financial year starts, 1 (January) to 12."),
  sales_threshold: settingsShape.shape.sales_threshold.describe("An order total from this amount up counts as a large order. 0 means no threshold."),
};

// Step 17: the monthly target belongs to the playbook (step 10), which only
// apps that load skills could read. The evals asked "what's our monthly sales
// target?" and no tool could answer, so reading the settings shows it too.
const readShape = settingsShape.extend({
  monthly_target: playbookShape.shape.monthly_target
    .nullable()
    .describe("The company's monthly revenue target in rupees (Rs), or null if no admin has set one. Set with update_company_playbook."),
});

export function registerCompanySettings(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      // Step 16: the token must carry sales:read (src/auth/scopes.ts).
      scopeChallenge: needs.read,
      title: "Company settings",
      description:
        "Show the user's company's settings: currency, the month its financial year starts, the order total that counts as a " +
        "large order, and its monthly sales target. Any member may see them. Use this when the user asks what the target or " +
        "any other setting is. show_dashboard compares sales with the target; the sales tools don't use the other settings yet, and their amounts are always in rupees.",
      inputSchema: z.strictObject({}),
      outputSchema: readShape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const [settings, playbook] = await Promise.all([getSettings(ctx), getPlaybook(ctx)]);
        const target = playbook?.monthly_target ?? null;
        const line = `- Monthly sales target: ${target === null ? "not set" : `Rs ${target}`}`;
        return {
          content: [{ type: "text", text: `${describe("Company settings", settings)}\n${line}` }],
          structuredContent: { ...settings, monthly_target: target },
        };
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      // Step 16: the token must carry company:admin (src/auth/scopes.ts).
      scopeChallenge: needs.admin,
      title: "Change company settings",
      description:
        "Change one or more of the company's settings. Settings you leave out stay as they are. Only company admins may use this; " +
        "for anyone else it returns a 'Forbidden (403)' error, which you should explain rather than retry. It changes the settings for " +
        "everyone in the company. Changing the currency doesn't convert any amounts. " +
        `${CONFIRMATION_NOTE} ` +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z
        .strictObject({
          currency: fields.currency.optional(),
          fiscal_year_start_month: fields.fiscal_year_start_month.optional(),
          sales_threshold: fields.sales_threshold.optional(),
          confirmation: confirmationArgument,
        })
        .refine(
          ({ confirmation: _token, ...changes }) => Object.values(changes).some((v) => v !== undefined),
          "Give at least one setting to change.",
        ),
      outputSchema: settingsShape,
      // It overwrites the old values, and doing it twice changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    // The write limit (step 11) comes first, before the admin check, so even a
    // refused member's calls count: nothing runs unmetered, however it ends.
    // Step 16 (SECURITY.md R2): then the person confirms by typing SAVE.
    async ({ confirmation, ...changes }, call) => {
      const blocked = (await checkWriteLimit(ctx)) ?? refuseUnlessAdmin(ctx, "change company settings");
      if (blocked) return blocked;
      const confirmed = await confirmAction(
        ctx,
        { tool: "update_company_settings", args: changes, action: `Change your company's settings for everyone: ${describeChanges(changes)}.`, typeThis: "SAVE" },
        call,
        confirmation,
      );
      if (!confirmed.confirmed) return confirmed.result;
      return answer("Settings saved", () => updateSettings(ctx, changes));
    },
  );
}

// The changes in words, for the confirmation message.
function describeChanges(changes: { currency?: string; fiscal_year_start_month?: number; sales_threshold?: number }): string {
  const parts: string[] = [];
  if (changes.currency !== undefined) parts.push(`currency to ${changes.currency} (amounts are not converted)`);
  if (changes.fiscal_year_start_month !== undefined) parts.push(`financial year to start in ${MONTHS[changes.fiscal_year_start_month - 1]}`);
  if (changes.sales_threshold !== undefined) parts.push(`large-order threshold to ${changes.sales_threshold === 0 ? "none" : changes.sales_threshold}`);
  return parts.join(", ");
}

async function answer(title: string, load: () => Promise<CompanySettings>): Promise<CallToolResult> {
  try {
    const settings = await load();
    return { content: [{ type: "text", text: describe(title, settings) }], structuredContent: { ...settings } };
  } catch (error) {
    return databaseErrorResult(error);
  }
}

function describe(title: string, settings: CompanySettings): string {
  const threshold = settings.sales_threshold === 0 ? "none" : String(settings.sales_threshold);
  return (
    `${title}:\n- Currency: ${settings.currency}\n- Financial year starts: ${MONTHS[settings.fiscal_year_start_month - 1]}\n` +
    `- Large-order threshold: ${threshold}`
  );
}
