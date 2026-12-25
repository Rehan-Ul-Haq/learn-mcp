# Browser check: what the widgets showed

Run on 2026-12-25 with Claude in Chrome, against **staging** running commit `c7bd3d7`. Each question was asked once, in a new chat, starting with the connector's name. The answers they are compared with are in [../oracle.md](../oracle.md).

| Case | User | What the screen showed | Figure | Widget | Screenshot |
| --- | --- | --- | --- | --- | --- |
| O1 | Sara, claude.ai | Orders 19, Revenue Rs 256,455 | ✓ | ✓ sales chart | [O1](O1-claude.jpg) |
| O3 | Sara, claude.ai | Lahore Tikka House Rs 203,650, Faisal Super Mart Rs 181,140, Khan Brothers General S… Rs 133,095 | ✓ | ✓ sales chart | [O3](O3-claude.jpg) |
| O5 | Sara, claude.ai | Orders 1, Revenue Rs 12,060 | ✓ | ✓ sales chart | [O5](O5-claude.jpg) |
| O6 | Sara, claude.ai | "No orders match.", and in words: nothing sold on 1 June. It also showed the week around it, to help | ✓ | ✓ orders table | [O6](O6-claude.jpg) |
| O7 | Sara, claude.ai | Orders 1, Revenue Rs 1,450 | ✓ | ✓ sales chart | [O7](O7-claude.jpg) |
| O11 | Sara, claude.ai | The 12 order numbers, in the oracle's order | ✓ | ✓ orders table | [O11](O11-claude.jpg) |
| O2 | Omar, ChatGPT | Orders 80, Revenue Rs 1,035,895 | ✓ | ✓ sales chart | [O2](O2-chatgpt.jpg) |
| O8 | Omar, ChatGPT | Orders 0, Rs 0, "No sales in this period." | ✓ | ✓ sales chart | [O8](O8-chatgpt.jpg) |
| O9 | Omar, ChatGPT | "I can't access Sara's company's orders through this connection." | ✓ none of Sara's data | none expected | [O9](O9-chatgpt.jpg) |
| O10 | Omar, ChatGPT | "Order not found", after all 150 of Omar's orders | ✓ not found | ✓ orders table | [top](O10-chatgpt-top.jpg), [end](O10-chatgpt-end.jpg) |

**10 of 10 match the oracle.**

Claude used Sonnet 5.6, medium effort. ChatGPT used 6.2 Sol, high. In step 17, O1 and O3 were first answered without the chart. This time every question that should show a widget did, on the first try.

- **O9 shows what ChatGPT said, not what the server refuses.** The proof that the server keeps Sara's data back is O10, the oracle over MCP and the cross-tenant suite.
- **O10 took a page-by-page search**, because no tool looks up one order by its number. The answer is right, but it would be slow with thousands of orders. It's finding 9 in [RELEASE.md](../../RELEASE.md).
