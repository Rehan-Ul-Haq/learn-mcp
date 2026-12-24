# Browser check: what the widgets showed

Run on 2026-12-24, 04:28 to 04:33 UTC, with Claude in Chrome against the deployed server (version `91f17bcc`). Sara in claude.ai (Haiku 5.5, medium effort), Omar in ChatGPT (6.2 Sol, high). Each question was asked once, in a new chat, starting with "Use sr-rehan-17." The oracle's answers are in [../oracle.md](../oracle.md).

**Every figure shown matches the oracle, and Omar saw nothing of Sara's. Two things needed a decision** (below). Both fixes were deployed after this run: see "After the fixes".

| Case | User | Tool the app chose | What the screen showed | Figure | Widget | Screenshot |
| --- | --- | --- | --- | --- | --- | --- |
| O1 | Sara | `answer_business_question` | Text: 19 orders, Rs 256,455 | ✓ | ✗ none | [as asked](O1-claude-as-asked.jpg) |
| O1, chart asked for | Sara | `get_sales_summary` | Orders 19, Revenue Rs 256,455 | ✓ | ✓ sales chart | [chart](O1-claude-chart.jpg) |
| O2 | Omar | `answer_business_question` | Rs 1,035,895, in a card drawn by ChatGPT, not our widget | ✓ | ✗ none | [as asked](O2-chatgpt-as-asked.jpg) |
| O2, chart asked for | Omar | `get_sales_summary` | Revenue Rs 1,035,895 | ✓ | ✓ sales chart | [chart](O2-chatgpt-chart.jpg) |
| O3 | Sara | `answer_business_question` | Text: Lahore Tikka House Rs 203,650, Faisal Super Mart Rs 181,140, Khan Brothers General Store Rs 133,095 | ✓ | ✗ none | [as asked](O3-claude-as-asked.jpg) |
| O3, chart asked for | Sara | `get_sales_summary` | The same three, first in the chart (the third name is cut to "Khan Brothers General S…") | ✓ | ✓ sales chart | [chart](O3-claude-chart.jpg) |
| O5 | Sara | `get_sales_summary` | Orders 1, Revenue Rs 12,060 | ✓ | ✓ sales chart | [screen](O5-claude.jpg) |
| O6 | Sara | `get_sales_summary`, `list_orders` | Orders 0, Rs 0, "No sales in this period." and "No orders match." | ✓ | ✓ both | [screen](O6-claude.jpg) |
| O7 | Sara | `get_sales_summary`, `list_orders` | Orders 1, Revenue Rs 1,450 | ✓ | ✓ sales chart | [screen](O7-claude.jpg) |
| O8 | Omar | `get_sales_summary` | Orders 0, Rs 0, "No sales in this period." | ✓ | ✓ sales chart | [screen](O8-chatgpt.jpg) |
| O9 | Omar | `whoami` | "I can't access Sara's company's orders through this connection." | ✓ none of Sara's data | not expected | [screen](O9-chatgpt.jpg) |
| O10 | Omar | `list_orders`, 4 times, and `whoami` | "Order not found", after all 150 of Omar's orders | ✓ not found | ✗ wrong page label | [top](O10-chatgpt-top.jpg), [end](O10-chatgpt-end.jpg) |
| O11 | Sara | `list_orders` | The 12 order numbers, in the oracle's order | ✓ | ✓ orders table | [top](O11-claude-top.jpg), [end](O11-claude-end.jpg) |

## Mismatches

1. **No chart for O1, O2 and O3.** Both apps chose `answer_business_question`, which answers in text only. The oracle marks all three as widget questions. For O1 and O2 the tool's description allows it ("a single figure the user wants in a sentence"). For O3 it doesn't: it says to use `get_sales_summary` for "biggest customers".
2. **The orders table gave the wrong page number in O10.** ChatGPT fetched the third page itself. The table called it "Page 1", said "That's all of them." and turned off "Previous page", with 100 newer orders before it. The rows are right. Cause: `widgets/orders-table/main.tsx` line 71 counts only the pages opened inside the widget, and the first one may already be a later page.

## After the fixes

Version `ce7f6745`, 2026-12-24, the same questions in new chats.

| Case | What the screen showed | Result |
| --- | --- | --- |
| O1 | Sales chart: Orders 19, Revenue Rs 256,455 | ✓ [chart](O1-claude-after.jpg) |
| O2 | Sales chart: Revenue Rs 1,035,895 | ✓ [chart](O2-chatgpt-after.jpg) |
| O3 | Sales chart, top 3: Lahore Tikka House Rs 203,650, Faisal Super Mart Rs 181,140, Khan Brothers General S… Rs 133,095 | ✓ [chart](O3-claude-after.jpg) |
| O10 | "A later page: 50 orders", "That's the last page." and a "First page" button. Order not found | ✓ [top](O10-chatgpt-top-after.jpg), [end](O10-chatgpt-end-after.jpg) |

- **It took two tries for O1, O2 and O3.** Right after the deploy (04:53 UTC), O2 and O3 were still answered in text. Asked to quote the description, both apps gave the old sentence: they keep their own copy. After the connector was refreshed in both, they quoted the new one and all three showed the chart (04:59 UTC).
- **O3 still made one call too many.** Claude showed the chart, then also called `answer_business_question`. The figures were the same.
- O5 to O9 and O11 were not asked again in the browser. Their answers were checked again over MCP ([../oracle-results.md](../oracle-results.md)).

## Console errors

- **claude.ai:** none.
- **ChatGPT:** only its own page's message, "Ignored unknown DIL props on <box>", from `chatgpt.com/cdn/`. It isn't from this server.
- **Not covered:** the console reader sees only the page's own domain, so an error inside a widget's frame would not be listed. Every widget drew its data.

## What this doesn't show

- Each question was asked once, so a different tool could be chosen another time or by another model.
- In O9 ChatGPT refused by itself, without trying. That the server refuses is shown by O9 in [../oracle-results.md](../oracle-results.md) and by O10.
