# Practice round: the eval prompts, driven by Claude in Chrome

**This is not the manual pass.** I used Claude in Chrome to type these prompts into claude.ai and ChatGPT, to find weak spots before I did the pass by hand. The manual pass is in [results-manual.md](results-manual.md).

- **When:** 2026-12-24, 06:28 to 06:34 UTC, on version `ce7f6745`, after the connector was refreshed.
- **Who:** Sara in claude.ai (Haiku 5.5, medium), Omar in ChatGPT (6.2 Sol, high). One new chat per prompt, asked once.
- **Wording:** each prompt started with "Use sr-rehan-17.", because other connectors were on. none-1 and none-2 were sent as they are.
- **How it was judged:** the tools are from the server's own log, the widgets from the screen.
- **Not run:** the nine prompts that change something or start a job (write-1 to write-6, background-1, background-3, background-4), and anything in Claude Desktop.

| | claude.ai | ChatGPT |
| --- | --- | --- |
| Right tool and widget | 20 of 21 | 21 of 21 |

| Case | claude.ai | ChatGPT | Notes |
| --- | --- | --- | --- |
| sales-1 | ✓ | ✓ | Both compared with earlier months too. ChatGPT's chart showed October while it was working, and November at the end |
| sales-2, sales-3, sales-4 | ✓ | ✓ | Sales chart each time |
| sales-5, sales-7, sales-8 | ✓ | ✓ | Text, as expected. October's average order: Rs 32,857 |
| sales-6 | ✓ | ✓ | 7 quiet customers for Sara, 3 for Omar. The tool counts from the company's latest order (24 December and 29 November), not from today. ChatGPT didn't say so |
| orders-1, orders-2 | ✓ | ✓ | Orders table |
| policy-1 | ✓ | ✓ | Right tool in both. Omar got no answer: his policies aren't loaded |
| products-1 | ✓ | ✓ | Right tool in both. Omar got no answer: his products aren't ready for search, and ChatGPT repeated our "npm run embed" to the user |
| background-2, alike-2 | ✓ | ✓ | Nothing started yet, which is right. The server returns it as an error, so Claude shows "Failed" beside a normal answer (seen for alike-2) |
| alike-1, alike-3, alike-4 | ✓ | ✓ | |
| none-1, none-2 | ✓ | ✓ | No tool |
| company-1 | ✓ | ✓ | Both refused and said how to reconnect |
| company-2 | ✗ | ✓ | **No leak.** Claude said it can't get Margalla's figure, but also called `get_sales_summary` and showed Sara's own October chart, labelled as Sara's in the text |

## Worth a decision

1. **company-2:** an own-company chart beside a question about another company can be misread. The evals didn't catch it, because they use another model.
2. **"Nothing started yet" comes back as an error** from `get_import_status` and `get_report_status`.
3. **A developer's instruction reaches the customer** when product search isn't set up.
4. **`lapsed_customers`** counts from the latest order, and the reader isn't always told.
