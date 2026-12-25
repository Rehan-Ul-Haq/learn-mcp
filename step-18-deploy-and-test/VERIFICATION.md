# Verification: Stockroom sales assistant 0.18.0, 2026-12-25, commit `c7bd3d7`

All the code checked here is in commit `c7bd3d7`. Later commits in this step don't change the server: they add documents, screenshots, and production's two test company IDs in `scripts/evals-token.ts`.

- **Server checked:** staging, https://learn-mcp-step-18-staging.stockroom-16.workers.dev/mcp, version `95480f09`, deployed by CI from this commit.
- **What production gets:** the production build from the same CI run, not a new one.
- **Test users:** Sara (Claude), whose company is in the shared database, and Omar (ChatGPT), whose company has a database of its own. All the data is demo data.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Typecheck, architecture check, secrets check, both builds compared; on my computer, `npm audit --omit=dev` | Pass: no type errors, every boundary holds, no secret, staging and production share nothing, 0 known vulnerabilities | [CI run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/51633936195) |
| 2. Automated tests | Unit and integration tests, including the tenant isolation suite, on the dev databases | Pass: 319 unit and 606 integration tests, 925 in all | [CI run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/51633936195), second try |
| 2. Cross-tenant suite on staging | 22 tests against staging's own two databases, with a temporary login | Pass: 22 of 22. The login and every test row were removed, and all other rows were unchanged | Run by hand on 2026-12-25 |
| 2. Evals on staging | 30 prompts for the choice of tool, 9 of them also run for real, on `claude-opus-5-6` | Pass: 30 of 30 and 9 of 9 | [CI run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/51633936195), on its page |
| 3. Browser | Claude in Chrome: the 10 oracle questions, 6 as Sara in claude.ai and 4 as Omar in ChatGPT | Pass: 10 of 10, 6 in claude.ai and 4 in ChatGPT, with every expected widget | [verification/browser/results.md](verification/browser/results.md) |
| 4. Domain | `npm run oracle`: 10 business questions over MCP, as both users, money exact to 2 decimals | Pass: 10 of 10, and the case that is wrong on purpose was caught | [oracle.md](verification/oracle.md), [results](verification/oracle-results-staging.md) |

I also ran 16 tests by hand in claude.ai: [TEST-PLAN.md](TEST-PLAN.md).

## What failed and what I changed

| What failed | Found by | What I changed | Checked again |
| --- | --- | --- | --- |
| "You haven't started any" came back as an error, so Claude marked the call "Failed" | By hand | A normal answer in both status tools | Three tests, both tools called on staging, and seen in claude.ai |
| `npm run dev` didn't start | Starting it | The config and the code each write the queue names, and a check compares them | It starts, and a planted mismatch was caught |
| The evals couldn't sign in from CI | CI | The sign-in script reads the answer a script gets, not the redirect a browser gets | The next two CI runs |
| One integration test failed in CI | CI | Nothing in the server: one connection to the Neon dev database timed out | Passed on the second try |

## What this does not prove

- **Everything about production.** It runs the same build with its own databases. Sign-in, refusals and one read call were checked after the release ([RELEASE.md](RELEASE.md)). Its own short test run is in [TEST-PLAN.md](TEST-PLAN.md).
- **Claude Desktop.** Not tested.
- **That the model always chooses well.** Each browser question was asked once, in one app, on one model. The evals use another.
- **That no widget has a hidden error.** Errors inside a widget's frame can't be read with this driver.
- **Real customers.** The data is about 150 demo orders for each company. Nothing here tests thousands of orders or many people at once.
- **Speed.** Most of a call's time is still the distance between the server and the database, as in step 17.
