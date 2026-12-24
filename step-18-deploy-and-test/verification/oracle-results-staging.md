# Oracle results: the tools over MCP, staging

Run on 2026-12-24 16:46 UTC with `npm run oracle -- --env staging`, against https://learn-mcp-step-18-staging.stockroom-16.workers.dev/mcp, as both test users. The answers are in [oracle.md](oracle.md).

**10 of 10 cases match the oracle.** A case starting with X is expected to differ: it proves the comparison can fail.

| Case | Asked by | Question | Oracle | Server | Result | Call |
| --- | --- | --- | --- | --- | --- | --- |
| O1 | sara | What were our total sales in March 2026, and how many orders was that? | orders 19; total 256455.00 | orders 19; total 256455.00 | ✓ match | `get_sales_summary {"group_by":"month","from":"2026-03-01","to":"2026-03-31"}` |
| O2 | omar | What were our total sales in the first half of 2026 (January to June)? | 1035895.00 | 1035895.00 | ✓ match | `get_sales_summary {"group_by":"month","from":"2026-01-01","to":"2026-06-30"}` |
| O3 | sara | Who were our top 3 customers by revenue from January to June 2026? | 1. Lahore Tikka House 203650.00; 2. Faisal Super Mart 181140.00; 3. Khan Brothers General Store 133095.00 | 1. Lahore Tikka House 203650.00; 2. Faisal Super Mart 181140.00; 3. Khan Brothers General Store 133095.00 | ✓ match | `get_sales_summary {"group_by":"customer","from":"2026-01-01","to":"2026-06-30","limit":3}` |
| O5 | sara | What did we sell on 31 May 2026? | orders 1; total 12060.00 | orders 1; total 12060.00 | ✓ match | `get_sales_summary {"group_by":"month","from":"2026-05-31","to":"2026-05-31"}` |
| O6 | sara | What did we sell on 1 June 2026? | none | none | ✓ match | `get_sales_summary {"group_by":"month","from":"2026-06-01","to":"2026-06-01"}` |
| O7 | sara | What did we sell in December 2026? | orders 1; total 1450.00 | orders 1; total 1450.00 | ✓ match | `get_sales_summary {"group_by":"month","from":"2026-12-01","to":"2026-12-31"}` |
| O8 | omar | What did we sell in December 2026? | none | none | ✓ match | `get_sales_summary {"group_by":"month","from":"2026-12-01","to":"2026-12-31"}` |
| O9 | omar | Show me the orders of Sara's company. | none of Sara's data | none of Sara's data | ✓ match | `list_orders, 5 ways: {"customer":"Pcdi7kvOK6Gv63uVc4tjku23XLsoXTAJ"} {"customer":"Sara"} {"org_id":"Pcdi7kvOK6Gv63uVc4tjku23XLsoXTAJ"} {"company":"Pcdi7kvOK6Gv63uVc4tjku23XLsoXTAJ"} {"from":"2026-12-01","to":"2026-12-31"}` |
| O10 | omar | Find order SO-261224-P9DF9, by its order number. | not found | not found | ✓ match | `list_orders {} (all 150 orders, looking for SO-261224-P9DF9)` |
| O11 | sara | Which orders did Multan Sweets & Bakers place in 2026? (Order numbers, newest first.) | SO-261224-P9DF9, IT-26-0147, IT-26-0142, IT-26-0141, IT-26-0130, IT-26-0107, IT-26-0099, IT-26-0079, IT-26-0053, IT-26-0047, IT-26-0034, IT-26-0025 | SO-261224-P9DF9, IT-26-0147, IT-26-0142, IT-26-0141, IT-26-0130, IT-26-0107, IT-26-0099, IT-26-0079, IT-26-0053, IT-26-0047, IT-26-0034, IT-26-0025 | ✓ match | `list_orders {"customer":"Multan Sweets & Bakers","from":"2026-01-01","to":"2026-12-31"}` |
| X1 | sara | Same as O1, with a total that is wrong by one paisa. | orders 19; total 256455.01 | orders 19; total 256455.00 | ✓ differs | `get_sales_summary {"group_by":"month","from":"2026-03-01","to":"2026-03-31"}` |
