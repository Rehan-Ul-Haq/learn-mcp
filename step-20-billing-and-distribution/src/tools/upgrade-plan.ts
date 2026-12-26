import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needs } from "../auth/scopes";
import { loadPlan, plansLink } from "../billing/gate";
import { isPaid, PRICE_LIST } from "../billing/plans";
import { forBilling, newUpgradeRequest } from "../billing/store";
import { databaseErrorResult } from "../sales/format";
import { askWithLink } from "../security/confirm";
import { checkWriteLimit } from "../state/rate-limit";
import type { TenantContext } from "../tenant/context";
import { refuseUnlessAdmin } from "./admin-only";

// Step 20: an admin asks in the chat to move to a paid plan.
//
// The tool never takes money, never asks for a card and never changes the plan.
// It sends the person to a page of ours in the browser (src/billing/pages.ts),
// which goes on to Stripe's:
//   - an app with URL-mode elicitation shows the address and opens it itself;
//   - any other app gets the same address as plain text.
//
// When the app comes back and says the page was opened, that proves nothing
// about a payment. So the tool reads the plan from Neon, which only Stripe's
// webhook changes (src/billing/webhook.ts), and says what is really there.
const PAID = PRICE_LIST.filter((plan) => plan.productId !== null);

const outputSchema = z.object({
  plan: z.string().describe("The plan the company is on right now."),
  status: z
    .enum(["pay_at_link", "waiting_for_payment", "upgraded", "manage_at_link", "not_opened"])
    .describe("upgraded only when Stripe has confirmed the payment."),
  link: z.string().nullable().describe("The web page to open, if there is something to do there."),
});

export function registerUpgradePlan(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "upgrade_plan",
    {
      scopeChallenge: needs.admin,
      title: "Move to a paid plan",
      description:
        "Start moving the user's company to a paid Stockroom plan: " +
        `${PAID.map((p) => `${p.id} ($${p.priceCents / 100} a month)`).join(" or ")}. Admins only. Use it only when the user ` +
        "asks to upgrade or to pay, not just because a limit was reached. Nothing is charged here: the user pays on a web page " +
        "that opens in their browser, and the plan changes only once Stripe confirms the payment. Never ask for card details. " +
        "To change or cancel a plan already paid for, this gives the page to do it on. To see the plan and usage, use get_my_plan.",
      inputSchema: z.strictObject({
        plan: z.enum(["pro", "team"]).describe("The plan the user chose."),
      }),
      outputSchema,
      // It reaches Stripe through the person's browser, and changes nothing itself.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ plan: wanted }, call) => {
      const limited = await checkWriteLimit(ctx);
      if (limited) return limited;
      const refused = refuseUnlessAdmin(ctx, "change the company's plan");
      if (refused) return refused;

      try {
        const { company, copy } = await loadPlan(ctx);
        const answer = (status: z.infer<typeof outputSchema>["status"], text: string, link: string | null = null): CallToolResult => ({
          content: [{ type: "text", text }],
          structuredContent: { plan: copy.name, status, link },
        });
        if (copy.planId === wanted) return answer("upgraded", `The company is on the ${copy.name} plan.`);
        if (isPaid(company.status)) {
          return answer(
            "manage_at_link",
            `The company already pays for ${copy.name}. The user can switch or cancel under Manage billing at ${plansLink()} (it opens in the browser).`,
            plansLink(),
          );
        }

        const plan = PAID.find((p) => p.id === wanted)!; // the schema allows only these
        const link = async () => {
          const id = await forBilling(ctx.orgId, (db) => newUpgradeRequest(db, ctx.orgId, ctx.userId, wanted), { write: true });
          return `${new URL(env.BETTER_AUTH_URL).origin}/billing/checkout/${id}`;
        };
        const asked = await askWithLink(
          ctx,
          {
            tool: "upgrade_plan",
            args: { plan: wanted },
            message: `Open Stockroom's page to move your company to ${plan.name} for $${plan.priceCents / 100} a month. You pay on Stripe's page, in your browser. The plan changes once Stripe confirms the payment.`,
            link,
          },
          call,
        );
        if (asked.status === "result") return asked.result;
        if (asked.status === "answered") {
          return asked.opened
            ? answer(
                "waiting_for_payment",
                `The page was opened, but Stripe hasn't confirmed a payment yet, so the company is still on ${copy.name}. Don't say it was ` +
                  "upgraded. Once the user has paid, check with get_my_plan; it usually takes less than a minute.",
              )
            : answer("not_opened", `The user didn't open the page. Nothing was charged, and the company is still on ${copy.name}.`);
        }
        const url = await link();
        return answer(
          "pay_at_link",
          `Give the user this link to move to ${plan.name} for $${plan.priceCents / 100} a month: ${url} . It opens in the browser, works for an ` +
            "hour, and only for them. Nothing has been charged or changed. Once they have paid, check with get_my_plan.",
          url,
        );
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}
