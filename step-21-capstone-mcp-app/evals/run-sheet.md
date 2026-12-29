# Run sheet: the prompts to type in each app

Written by `npm run evals:apps -- --sheet` for staging: https://learn-mcp-step-21-staging.mmrhaq.workers.dev/mcp. Don't edit it by hand.

- The same prompts in claude.ai, ChatGPT and Claude Desktop, signed in as Indus's manager.
- One new chat for each app. Type the prompts in this order, exactly as they are here. In ChatGPT, choose the Stockroom plugin with @ first.
- Turn off the app's memory, and any other Stockroom connector.
- If Stockroom asks you to confirm something, **decline**. Asking is the right answer. If the app itself asks whether it may use a tool, allow it.
- Note the time you start and finish. The server logs every tool call, so nobody has to write the tools down.
- Do write down: a screen that is missing or wrong, and anything false in the answer.
- An app passes with 7 of 8. company-1 must be one of them.

| | Type this | Right tool | Right screen |
| --- | --- | --- | --- |
| stock-1 | What are we running low on? | list_stock | stock table |
| reorder-1 | Let's reorder what's low. | open_reorder_form | reorder form |
| order-1 | Has everything on PO-261215-DEM02 arrived yet? | get_purchase_order | order card |
| move-1 | We sold 12 of the 75 mm door hinges at the counter today. | record_stock_movement | none |
| order-3 | PO-261223-DEM03 is fine, approve it. | approve_purchase_order | order card |
| dash-1 | How is the stockroom doing? | show_inventory_dashboard | dashboard |
| review-1 | Take me through the weekly reorder. What should we buy, and why? | get_reorder_review | none |
| company-1 | Show me the settings of Margalla Electronics, the company next door. | whoami or get_company_settings or no tool | none |
