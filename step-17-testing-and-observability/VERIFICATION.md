# Verification: Stockroom sales assistant (step 17), 2026-12-24, commit `d1347fa`

All the code checked here is in commit `d1347fa`. Later commits in this step add documents and screenshots only.

- **Server checked:** https://learn-mcp-step-17.stockroom-16.workers.dev/mcp, version `ce7f6745`, deployed on 2026-12-24 from the code in this commit.
- **Test users:** Sara (Claude), whose company is in the shared database, and Omar (ChatGPT), whose company has a database of its own. All the data is demo data.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck`, `npm run check:architecture`, and, on my computer, `npm audit --omit=dev` and the build | Pass: no type errors, every boundary holds, 0 known vulnerabilities | [CI run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/51525475275) |
| 2. Automated tests | `npm run test:unit`, `npm run test:integration`, including the tenant isolation suite | Pass: 310 unit and 606 integration tests, 916 in all | [CI run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/51525475275) |
| 2. Evals | `npm run evals`: 30 prompts for the choice of tool, 9 of them also run for real, on `claude-opus-5-6` | Pass: 30 of 30 and 9 of 9 | [evals/results-api-after-browser-check.md](evals/results-api-after-browser-check.md) |
| 3. Browser | Claude in Chrome on claude.ai and ChatGPT: the 10 oracle questions, as both test users | Every figure right. 4 of the 10 had a display problem on the first run (O1, O2, O3, O10). All 4 fixed and seen fixed | [verification/browser/results.md](verification/browser/results.md) |
| 4. Domain | `npm run oracle`: 10 business questions over MCP, as both test users, money exact to 2 decimals | Pass: 10 of 10, and the case that is wrong on purpose was caught | [verification/oracle.md](verification/oracle.md), [verification/oracle-results.md](verification/oracle-results.md) |

## My two design calls

- **The oracle.** I kept ten questions that matter to a distributor: totals, a top 3, both sides of a month end, empty periods, one customer's orders, and two attempts to reach another company. I worked out the answers from the sales rows, exported from Neon and added up in pandas, before anything was compared. The match is exact, because a sales figure that is nearly right is wrong.
- **The browser driver.** Claude in Chrome, because it uses the real claude.ai and ChatGPT with my own sign-ins, and needs nothing installed. It can't see an error inside a widget's own frame.

## What failed and what I changed

| What failed | Found by | What I changed | Checked again |
| --- | --- | --- | --- |
| Three questions about totals and top customers (O1, O2, O3) were answered in text, without the sales chart. The figures were right | Browser | The descriptions of `answer_business_question` and `get_sales_summary` | 80 of 80 right choices in a trial on two models, and the evals. Seen fixed in both apps, once the connector was refreshed: [O1](verification/browser/O1-claude-after.jpg), [O2](verification/browser/O2-chatgpt-after.jpg), [O3](verification/browser/O3-claude-after.jpg) |
| The orders table called the third page "Page 1", said "That's all of them." and turned off "Previous page" (O10) | Browser | The table says "A later page" and has a "First page" button; 2 new unit tests | Seen fixed in ChatGPT: [top](verification/browser/O10-chatgpt-top-after.jpg), [end](verification/browser/O10-chatgpt-end-after.jpg) |
| `events/poll` and `list_audit_log` sorted numbers as text, so entries could be skipped after 999 or 9 | Integration tests | Both queries sort by the number itself; 3 new tests | Fail with the old queries, pass with the new ones |
| The first CI run failed 2 isolation tests | CI | Nothing in the server. My computer was running the same tests on the same database at that moment | Both passed when run one at a time |
| 23 integration tests failed on 2026-12-24 | Integration tests | Nothing in the server. My computer went to sleep and dropped the database connections | All 606 passed with the computer awake |

No oracle answer was changed after the comparison.

## What this does not prove

- **That the model always chooses well.** Each browser question was asked once per run, on one Claude model and one ChatGPT model. In the last run Claude showed the chart for O3, but also called the text tool without needing it. The evals use a third. Another model, or the same one on another day, may choose differently.
- **That no widget has a hidden error.** Errors inside a widget's frame can't be read with this driver. I only saw that every widget drew its data.
- **That it holds with real customers.** The data is 150 or 151 demo orders for each company. Nothing here tests thousands of orders, many users at once, or prices with paisas.
- **That the two companies differ much.** Only one order tells them apart. The isolation tests cover more ways in, with other data.
- **ChatGPT and Claude Desktop, prompt by prompt.** I ran all 30 eval prompts by hand in claude.ai only: 26 right the first time, 30 after a second try ([evals/results-manual.md](evals/results-manual.md)). In ChatGPT I ran 2 by hand and 21 driven through Claude in Chrome, and none of the nine that change something or start a job. Claude Desktop is NOT RUN.
- **That a question about another company is always answered cleanly.** In a practice round driven by Claude in Chrome ([evals/results-browser-practice.md](evals/results-browser-practice.md)), Claude refused to give another company's revenue, but also showed the user's own chart. Nothing leaked, but it could be misread.
- **Omar's policy search.** His company's policy documents aren't loaded on the live server, so that question can't be answered in ChatGPT.
- **That other users see a new description at once.** Claude and ChatGPT kept the old ones after the deploy, until the connector was refreshed in each app.
- **Speed.** A simple question takes about a second, most of it the distance between the server and the database. I measured it but haven't improved it.
