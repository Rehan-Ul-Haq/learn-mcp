import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needs } from "../auth/scopes";
import { databaseErrorResult } from "../results";
import { CONFIRMATION_NOTE, confirmAction, confirmationArgument } from "../security/confirm";
import type { TenantContext } from "../tenant/context";
import { type CompanySettings, getSettings, settingsShape, updateSettings } from "../tenant/settings";
import { MANAGERS_ONLY, refuseUnlessManager } from "./manager-only";

const fields = {
  currency: settingsShape.shape.currency.describe("Three-letter currency code, such as PKR or USD."),
  time_zone: settingsShape.shape.time_zone.describe("The company's time zone, such as Asia/Karachi. It decides which day a delivery is late."),
  approval_limit: settingsShape.shape.approval_limit.describe(
    "Purchase orders up to this total are approved at once; larger ones wait for a manager. 0 means every order waits.",
  ),
};

export function registerCompanySettings(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      scopeChallenge: needs.read,
      title: "Company settings",
      description:
        "Show the user's company's settings: its currency, its time zone and its approval limit (the largest purchase order " +
        "that needs no manager). Everyone in the company may see them. Use this when the user asks what a setting is, or " +
        "whether an order of some size would need approval.",
      inputSchema: z.strictObject({}),
      outputSchema: settingsShape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const settings = await getSettings(ctx);
        return { content: [{ type: "text", text: describe("Company settings", settings) }], structuredContent: { ...settings } };
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      scopeChallenge: needs.admin,
      title: "Change company settings",
      description:
        `Change one or more of the company's settings, for everyone in it. Settings you leave out stay as they are. ${MANAGERS_ONLY} ` +
        "Changing the currency doesn't convert any amounts. A new approval limit applies to orders raised from then on. " +
        CONFIRMATION_NOTE,
      inputSchema: z
        .strictObject({
          currency: fields.currency.optional(),
          time_zone: fields.time_zone.optional(),
          approval_limit: fields.approval_limit.optional(),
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
    async ({ confirmation, ...changes }, call) => {
      const refused = refuseUnlessManager(ctx, "change company settings");
      if (refused) return refused;
      const confirmed = await confirmAction(
        ctx,
        { tool: "update_company_settings", args: changes, action: `Change your company's settings for everyone: ${describeChanges(changes)}.`, typeThis: "SAVE" },
        call,
        confirmation,
      );
      if (!confirmed.confirmed) return confirmed.result;
      try {
        const settings = await updateSettings(ctx, changes);
        return { content: [{ type: "text", text: describe("Settings saved", settings) }], structuredContent: { ...settings } };
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}

// The changes in words, for the confirmation message.
function describeChanges(changes: Partial<CompanySettings>): string {
  const parts: string[] = [];
  if (changes.currency !== undefined) parts.push(`currency to ${changes.currency} (amounts are not converted)`);
  if (changes.time_zone !== undefined) parts.push(`time zone to ${changes.time_zone}`);
  if (changes.approval_limit !== undefined) {
    parts.push(
      changes.approval_limit === 0
        ? "approval limit to 0, so every purchase order waits for a manager"
        : `approval limit to ${changes.approval_limit}, so purchase orders up to that total need no manager`,
    );
  }
  return parts.join(", ");
}

function describe(title: string, { currency, time_zone, approval_limit }: CompanySettings): string {
  const limit = approval_limit === 0 ? "0 (every purchase order waits for a manager)" : `${currency} ${approval_limit}`;
  return `${title}:\n- Currency: ${currency}\n- Time zone: ${time_zone}\n- Approval limit: ${limit}`;
}
