# Verification: Stockroom Inventory

- **Commit:** `8580f62`, the code that is live on staging and production. The tagged commit adds only documents to it
- **Server:** staging, `https://learn-mcp-step-21-staging.mmrhaq.workers.dev/mcp`
- **Date:** 29 December 2026

| Level | What runs | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Typecheck, architecture check and secrets check | Passed on `8580f62` | [the CI run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/52529413219) |
| 2. Automated tests | Unit and integration tests, the cross-tenant suite, and the 25 eval prompts through the Claude API | Passed on `8580f62`: every test, and 25 of 25 prompts (the pass mark is 23) | [the CI run](https://github.com/Rehan-Ul-Haq/learn-mcp/actions/runs/52529413219) |
| 3. The app in a browser | Claude in Chrome asks the oracle's questions against staging, as my test users only, and writes down what the screens show: Margalla's in claude.ai, Indus's in ChatGPT | 29 December 2026: 14 of 14 match, and all four screens appeared. This was before the last change, to the reorder form. I checked that form again in ChatGPT on staging before the release | [results and pictures](verification/browser/results.md) |
| 4. Business answers | `npm run oracle`: the answers I worked out myself, compared with what the server's tools return | 29 December 2026: 12 of 14 at first, 14 of 14 after I decided the two mismatches below. Run again on `8580f62`: 11 of 14, and the 3 differences come from one sale I had recorded since (below). The case that is wrong on purpose was caught every time | [oracle.md](verification/oracle.md), [first run](verification/oracle-results-staging-first.md), [second run](verification/oracle-results-staging.md), [on the release](verification/oracle-results-staging-release.md) |

## How levels 3 and 4 are run

1. I choose the cases in [oracle.md](verification/oracle.md) from the client's acceptance tests, and confirm the match rule.
2. I work out each answer from the rows on the staging branch, before I see any answer from the server.
3. `npm run oracle` compares the tools' answers. One case is wrong on purpose, and must be caught.
4. Claude in Chrome asks the same questions. **I sign in myself. Claude never types a password.** It records the figures, any console error and a screenshot, not an opinion.
5. **No code changes until I have read every mismatch.** Each one gets a line below, whoever was wrong.

The browser is Claude in Chrome because it uses the real claude.ai and ChatGPT, with my own sign-in, the way a customer would. Its weak spot: it may miss an error inside a screen's own frame. The 18 screen scenarios (`npm run widgets:preview`) cover that part on my computer.

## Mismatches, and what I decided

Two in the first run on 29 December 2026, and three with one cause on the release. The app didn't change because of any of them.

| Case | Oracle | Server or screen | Who was wrong | What I decided |
| --- | --- | --- | --- | --- |
| O4, most used products | ANC-M10 64; NAL-050 55; HNG-075 54 | The same products, numbers and order, but with names instead of codes | The comparison script | The script now looks up each product's code |
| O9, what to order from Karachi Fasteners | NAL-050 25; SCR-440 56 | SCR-440 56 | My answer | 100 nails are already coming, so nothing more is needed. I had raised 0 to the supplier's minimum of 25. The client doesn't want to order twice what is already on its way. The rule in oracle.md now says so |
| O1, O4 and O8 on the release | Stock worth 218,160; HNG-075 used 54; HNG-075 not low | 217,140; 66; low, with 40 left | Nobody: the data had changed | After I wrote my answers, I sold 12 of HNG-075 in my ChatGPT run. 12 × 85 is the 1,020 less in stock, 54 + 12 is 66, and 52 − 12 is 40. My answers stay as they were on the day I worked them out |

## What this does not prove

- That real people find the app easy. One client has tried it ([his trial](CLIENT.md#the-trial)).
- How it behaves with thousands of products, or many people at once.
- Reminder emails. They are switched off, so only the waiting and recording are tested.
- That a model always picks the right tool. The evals show how often it did on that day, with that model.
