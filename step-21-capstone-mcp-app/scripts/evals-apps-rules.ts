// Which apps the 25 prompts are run in, and which tools change something.
// Apart from scripts/evals-apps.ts, so the tests can read it without Node.

export const APPS = { claude: "claude.ai", desktop: "Claude Desktop", chatgpt: "ChatGPT" } as const;
export type App = keyof typeof APPS;

// test/evals.test.ts keeps this in step with the server.
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  "approve_purchase_order", "cancel_purchase_order", "correct_stock", "create_purchase_order", "import_list", "invite_member", "mark_purchase_order_sent",
  "receive_purchase_order", "record_stock_movement", "remove_member", "save_product", "save_supplier", "update_company_settings", "update_reorder_rules",
]);
