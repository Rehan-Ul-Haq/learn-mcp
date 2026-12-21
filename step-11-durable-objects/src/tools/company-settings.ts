import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { databaseErrorResult } from "../sales/format";
import type { TenantContext } from "../tenant/context";
import { type CompanySettings, getSettings, settingsShape, updateSettings } from "../tenant/settings";
import { checkWriteLimit } from "../state/rate-limit";
import { WRITE_LIMIT } from "../state/user-state";
import { refuseUnlessAdmin } from "./admin-only";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const fields = {
  currency: settingsShape.shape.currency.describe("Three-letter currency code, such as PKR or USD."),
  fiscal_year_start_month: settingsShape.shape.fiscal_year_start_month.describe("Month the financial year starts, 1 (January) to 12."),
  sales_threshold: settingsShape.shape.sales_threshold.describe("An order total from this amount up counts as a large order. 0 means no threshold."),
};

export function registerCompanySettings(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Company settings",
      description:
        "Show the user's company's settings: currency, the month its financial year starts, and the order total that counts as a " +
        "large order. Any member may see them. The sales tools don't use these settings yet: their amounts are always in rupees.",
      inputSchema: z.strictObject({}),
      outputSchema: settingsShape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => answer("Company settings", () => getSettings(ctx)),
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Change company settings",
      description:
        "Change one or more of the company's settings. Settings you leave out stay as they are. Only company admins may use this; " +
        "for anyone else it returns a 'Forbidden (403)' error, which you should explain rather than retry. It changes the settings for " +
        "everyone in the company, so confirm the new values with the user first. Changing the currency doesn't convert any amounts. " +
        `Counts toward the user's limit of ${WRITE_LIMIT} changes a minute.`,
      inputSchema: z
        .strictObject({
          currency: fields.currency.optional(),
          fiscal_year_start_month: fields.fiscal_year_start_month.optional(),
          sales_threshold: fields.sales_threshold.optional(),
        })
        .refine((changes) => Object.values(changes).some((v) => v !== undefined), "Give at least one setting to change."),
      outputSchema: settingsShape,
      // It overwrites the old values, and doing it twice changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    // The write limit (step 11) comes first, before the admin check, so even a
    // refused member's calls count: nothing runs unmetered, however it ends.
    async (changes) =>
      (await checkWriteLimit(ctx)) ??
      refuseUnlessAdmin(ctx, "change company settings") ??
      answer("Settings saved", () => updateSettings(ctx, changes)),
  );
}

async function answer(title: string, load: () => Promise<CompanySettings>): Promise<CallToolResult> {
  try {
    const settings = await load();
    const threshold = settings.sales_threshold === 0 ? "none" : String(settings.sales_threshold);
    const text =
      `${title}:\n- Currency: ${settings.currency}\n- Financial year starts: ${MONTHS[settings.fiscal_year_start_month - 1]}\n` +
      `- Large-order threshold: ${threshold}`;
    return { content: [{ type: "text", text }], structuredContent: { ...settings } };
  } catch (error) {
    return databaseErrorResult(error);
  }
}
