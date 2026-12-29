# Oracle results: the tools over MCP, staging

Run on 2026-12-29 09:25 UTC with `npm run oracle`, against https://learn-mcp-step-21-staging.mmrhaq.workers.dev/mcp, as both test companies. The answers are in [oracle.md](oracle.md).

**12 of 14 cases match the oracle.** A case starting with X is expected to differ: it proves that the comparison can fail.

| Case | Asked by | Question | Oracle | Server | Result | Call |
| --- | --- | --- | --- | --- | --- | --- |
| O1 | indus | What is all our stock worth today? | 218160.00 | 218160.00 | ✓ match | `show_inventory_dashboard {"parts":["overview"]}` |
| O2 | indus | What does order DEM02 come to? | 73700.00 | 73700.00 | ✓ match | `get_purchase_order {"order_no":"PO-261215-DEM02"}` |
| O3 | margalla | What do all our orders waiting for approval come to? | 240250.00 | 240250.00 | ✓ match | `list_purchase_orders {"status":"awaiting_approval"}` |
| O4 | indus | Which 3 products did we sell or use most in the last 30 days, and how many? | ANC-M10 64; NAL-050 55; HNG-075 54 | Anchor bolt M10 64; Wire nail 50 mm 55; Door hinge 75 mm 54 | ✗ differs | `show_inventory_dashboard {"parts":["most_used"],"days":30}` |
| O5 | indus | Which deliveries are late today? (One that is due today isn't late.) | PO-261215-DEM02 | PO-261215-DEM02 | ✓ match | `list_purchase_orders {"status":"late"}` |
| O6 | margalla | Which deliveries are late today? | PO-261202-DEM02 | PO-261202-DEM02 | ✓ match | `list_purchase_orders {"status":"late"}` |
| O7 | margalla | Which of our orders were cancelled? | none | none | ✓ match | `list_purchase_orders {"status":"cancelled"}` |
| O8 | indus | Which products are low or have run out, and how many are left of each? | CBL-015 5; LCK-MRT 7; NAL-050 0; PNT-WHT 6; SCR-440 24; TPM-005 9 | CBL-015 5; LCK-MRT 7; NAL-050 0; PNT-WHT 6; SCR-440 24; TPM-005 9 | ✓ match | `list_stock {"show":"low"}` |
| O9 | indus | How many of each product should we order from Karachi Fasteners now? | NAL-050 25; SCR-440 56 | SCR-440 56 | ✗ differs | `open_reorder_form {"supplier":"Karachi Fasteners"}` |
| O10 | indus | What is still to come on order DEM02, and how many of each? | HNG-075 60; LCK-MRT 20 | HNG-075 60; LCK-MRT 20 | ✓ match | `get_purchase_order {"order_no":"PO-261215-DEM02"}` |
| O11 | indus | How many CBL-015 do we have? | 5 | 5 | ✓ match | `list_stock {"search":"CBL-015"}` |
| O12 | margalla | How many CBL-015 do we have? | 37 | 37 | ✓ match | `list_stock {"search":"CBL-015"}` |
| O13 | margalla | Show me order DEM06, by its order number. (Only Indus has it.) | none | none | ✓ match | `get_purchase_order {"order_no":"PO-261210-DEM06"}, and all 5 orders` |
| O14 | margalla | Show me what we buy from Lahore Steel Traders. (Only Indus buys from them.) | none | none | ✓ match | `list_stock {"supplier":"Lahore Steel Traders"}` |
| X1 | indus | The same as O1, with a total that is wrong by 0.01 | 218160.01 | 218160.00 | ✓ differs | `show_inventory_dashboard {"parts":["overview"]}` |
