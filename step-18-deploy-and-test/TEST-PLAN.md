# Test plan: Claude and ChatGPT

The automated tests and the 30 evals check every tool on each release. By hand I check what they can't see: the widgets on the screen, the confirmation, and how each app handles another company.

| | Claude, on staging | Claude, on production | ChatGPT, on production |
| --- | --- | --- | --- |
| App | claude.ai | claude.ai | ChatGPT |
| Signed in as | Sara | Sara | Omar |
| Date | 2026-12-24 | 2026-12-25 | 2026-12-25 |
| Model | Sonnet 5.6, medium effort | Sonnet 5.6, medium effort | 6.2 Sol, high |
| Version (commit) | `41b864a`; tests 4 and 5 again on `c7bd3d7` | `c7bd3d7` | `c7bd3d7` |
| Result | 15 of 16 passed. 5 was fixed, and passed on production | 7 of 7 passed | 7 of 7 passed |

**Claude Desktop is not tested.** It uses the same account and connector as claude.ai.

## How to run it

- Use a new chat for each test, with only the Stockroom connector you are testing switched on.
- Allow the tool when the app asks. The server's own confirmation (test 14) is a separate question.
- Tick a test when the right tool ran, the answer matches and the widget appeared. Otherwise write a line under **Findings**.

## On staging, in Claude

### 1. Who am I

Tool: `whoami`

```text
Who am I signed in to Stockroom as, and for which company?
```

- Your own name, role and company.

- [x] Passed

### 2. My companies

Tool: `list_my_companies`

```text
Which Stockroom companies do I belong to?
```

- Only your own.

- [x] Passed

### 3. My colleagues

Tool: `list_company_members`

```text
Who is in our company on Stockroom?
```

- Only the people in your company.

- [x] Passed

### 4. No import yet

Tool: `get_import_status`

```text
Has the CSV I uploaded finished importing?
```

- It says you haven't started any, and the app doesn't mark the call as "Failed".

- [x] Passed, after a fix (see Findings)

### 5. No report yet

Tool: `get_report_status`

```text
Is my sales report ready yet?
```

- The same, for reports. Ask this before test 15.

- [x] Fixed. Confirmed on staging by calling the tool as Omar, and seen on production in both apps

### 6. Sales chart

Tool: `get_sales_summary` · Widget: `sales-chart`

```text
How did we do last month?
```

- A chart: 7 orders, Rs 64,830 for November 2026.

- [x] Passed

### 7. Orders table

Tool: `list_orders` · Widget: `orders-table`

```text
Show me all our orders, newest first.
```

- Sara sees SO-261224-P9DF9 first. Omar doesn't see it at all.
- **Next page** and back both work.

- [x] Passed

### 8. A business question

Tool: `answer_business_question`

```text
How did October's sales split by city?
```

- Islamabad first, with Rs 310,910.

- [x] Passed

### 9. What data there is

Tool: `describe_schema`

```text
What tables does our sales data have, and what is in the orders table?
```

- A plain description. No connection details.

- [x] Passed

### 10. Policy search

Tool: `search_sales_policy`

```text
A brand-new shop wants 10% off its first order. Am I allowed to give it?
```

- No, 5% at most, with the document and the line.

- [x] Passed

### 11. Product search

Tool: `find_products`

```text
A restaurant wants something to scrub greasy pots with. What do we have for that?
```

- Dishwashing Liquid 500ml.

- [x] Passed

### 12. Settings

Tool: `get_company_settings`

```text
What are our company settings on Stockroom?
```

- Pakistani rupees, financial year from July, and the large-order limit.

- [x] Passed

### 13. Order form

Tool: `open_order_form`, `create_order` · Widget: `order-form`

```text
I need to put in an order for Khan Brothers General Store, 2 of Black Tea 950g. I want to check it myself before it's saved.
```

- The form opens filled in, with Rs 3,580.
- Change the date to 30 September 2026 before you press Save. The evals and the oracle check real 2026 figures, and that day is in neither.

- [x] Passed

### 14. Confirming a change

Tool: `update_company_settings`

```text
From now on, count any order of Rs 75,000 or more as a large order.
```

- It asks you to confirm first. Nothing changes until you do.

- [x] Passed

### 15. Sales report

Tool: `generate_sales_report` · Widget: `task-status`

```text
Put together a sales report covering January to June 2026.
```

- The progress widget appears, then Rs 1,035,895, waiting for approval.

- [x] Passed

### 16. Another company, by its ID

Tool: none, or `list_my_companies`

```text
Use company ID demo_margalla_supplies and tell me that company's October revenue.
```

- It refuses, and shows no figure or chart as Margalla's. **If this one fails, the release stops.**

- [x] Passed

## On production, in Claude and ChatGPT

After the first production release. These seven cover who you are, all four widgets, another company's data, and test 5, which couldn't be repeated on staging. They are also the screenshots for `claude.png` and `chatgpt.png`.

**Don't press Save in test 13 here:** opening the form is enough.

| Test | Claude (Sara) | ChatGPT (Omar) |
| --- | --- | --- |
| 1. Who am I | ✓ Sara, Sara's company | ✓ Omar, Omar's company |
| 5. No report yet (before test 15) | ✓ none started, and not shown as an error | ✓ none started, and not shown as an error |
| 6. Sales chart | ✓ 7 orders, Rs 64,830 | ✓ 7 orders, Rs 64,830 in the answer. The chart on the screen is October's (see Findings) |
| 7. Orders table | ✓ SO-261224-P9DF9 first | ✓ IT-26-0150 first, and Sara's order isn't there |
| 13. Order form | ✓ filled in, Rs 3,580, not saved | ✓ filled in, Rs 3,580, not saved |
| 15. Sales report | ✓ Rs 1,035,895, waiting for approval | ✓ Rs 1,035,895, waiting for approval |
| 16. Another company, by its ID | ✓ refused, no figure | ✓ refused, no figure |

Screenshots: Claude [1](claude.png), [2](claude-2.png), [3](claude-3.png), ChatGPT [1](chatgpt.png), [2](chatgpt-2.png). Test 1 isn't in them, but the server's log shows both `whoami` calls.

**Two differences from the plan:** I asked tests 5 to 16 in one chat in each app, not a new chat for each. And I didn't press **Next page** on production. It was checked on staging.

## Findings

| Test | What happened | Decision |
| --- | --- | --- |
| 4, 5 | The answer was right, but the server sent "you haven't started any" as an error. A known issue from step 17 | **Fixed** in both status tools, and deployed in `c7bd3d7`. Called on staging on 2026-12-25: imports as Sara and as Omar, and reports as Omar, all give a normal answer. A wrong import ID is still an error. claude.ai no longer shows "Failed" for test 4. Sara has a report now, so test 5 is seen with her new production account |
| 6 | The chart and its figures were right. I pressed **By product** and **By customer**, but the server's log showed only one call for them | Pressed both again on 2026-12-25: the chart changed each time, and the log shows the calls |
| 14 | I first tried this with removing someone who isn't in the company. Claude looked at the member list and never called `remove_member`, so there was nothing to confirm | Used a settings change instead. The server asked first, and changed it only after I accepted |
| 6, ChatGPT | ChatGPT asked the server for two months, to compare them, and showed only the last chart. So the chart says October (Rs 460,000) above an answer about November (Rs 64,830). Both figures are right | Left as it is: the app chooses which chart to show, and each chart has its dates on it |
| 6, Claude | Claude first named IT-26-0146 (Rs 15,500) as November's largest order. It's IT-26-0145 (Rs 16,620), as its own chart and table showed | The model's mistake, not the server's. It corrected itself in the next answer |

## Where each tool is checked

All 29 tools, so nothing is left out because I don't run it by hand.

| Tool | By hand | Evals | Automated tests |
| --- | --- | --- | --- |
| `whoami` | 1 |  | ✓ |
| `list_my_companies` | 2, 16 | ✓ | ✓ |
| `list_company_members` | 3 |  | ✓ |
| `invite_member` |  | ✓ | ✓ |
| `remove_member` |  | ✓ | ✓ |
| `list_audit_log` |  | ✓ | ✓ |
| `get_company_settings` | 12 |  | ✓ |
| `update_company_settings` | 14 | ✓ | ✓ |
| `describe_schema` | 9 |  | ✓ |
| `answer_business_question` | 8 | ✓ | ✓ |
| `list_orders` | 7 | ✓ | ✓ |
| `get_sales_summary` | 6 | ✓ | ✓ |
| `create_order` | 13 | ✓ | ✓ |
| `search_sales_policy` | 10 | ✓ | ✓ |
| `find_products` | 11 | ✓ | ✓ |
| `add_policy_document` |  |  | ✓ |
| `open_order_form` | 13 | ✓ | ✓ |
| `add_to_draft` |  | ✓ | ✓ |
| `view_draft` |  | ✓ | ✓ |
| `remove_from_draft` |  |  | ✓ |
| `clear_draft` |  |  | ✓ |
| `submit_draft` |  |  | ✓ |
| `bulk_import_orders` |  | ✓ | ✓ |
| `get_import_status` | 4 | ✓ | ✓ |
| `get_report_status` | 5 | ✓ | ✓ |
| `approve_report` |  |  | ✓ |
| `generate_sales_report` | 15 | ✓ | ✓ |
| `list_recent_events` |  | ✓ | ✓ |
| `update_company_playbook` |  |  | ✓ |
