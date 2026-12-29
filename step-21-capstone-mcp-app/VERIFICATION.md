# Verification: Stockroom Inventory

> **Draft. This is not evidence yet.** Levels 3 and 4 have run on staging. I fill in the date, the commit and each result when it has really run.

- **Commit:** to do
- **Server:** staging, `https://learn-mcp-step-21-staging.mmrhaq.workers.dev/mcp`
- **Date:** to do

| Level | What runs | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Typecheck, architecture check, secrets check, and my own review of the changes | to do, on the commit | the CI run |
| 2. Automated tests | Unit and integration tests, the cross-tenant suite, and the 25 eval prompts through the Claude API | to do, on the commit | the CI run, `evals/results-api-staging-ci.md` |
| 3. The app in a browser | Claude in Chrome asks the oracle's questions against staging, as my test users only, and writes down what the screens show: Margalla's in claude.ai, Indus's in ChatGPT | 29 December 2026: 14 of 14 match, and all four screens appeared | [results and pictures](verification/browser/results.md) |
| 4. Business answers | `npm run oracle`: the answers I worked out myself, compared with what the server's tools return | 29 December 2026: 12 of 14 at first, 14 of 14 after I decided the two mismatches below. The case that is wrong on purpose was caught both times | [oracle.md](verification/oracle.md), [first run](verification/oracle-results-staging-first.md), [last run](verification/oracle-results-staging.md) |

## How levels 3 and 4 are run

1. I choose the cases in [oracle.md](verification/oracle.md) from the client's acceptance tests, and confirm the match rule.
2. I work out each answer from the rows on the staging branch, before I see any answer from the server.
3. `npm run oracle` compares the tools' answers. One case is wrong on purpose, and must be caught.
4. Claude in Chrome asks the same questions. **I sign in myself. Claude never types a password.** It records the figures, any console error and a screenshot, not an opinion.
5. **No code changes until I have read every mismatch.** Each one gets a line below, whoever was wrong.

The browser is Claude in Chrome because it uses the real claude.ai and ChatGPT, with my own sign-in, the way a customer would. Its weak spot: it may miss an error inside a screen's own frame. The 17 screen scenarios (`npm run widgets:preview`) cover that part on my computer.

## Mismatches, and what I decided

Two, both in the first run on 29 December 2026. The app didn't change.

| Case | Oracle | Server or screen | Who was wrong | What I decided |
| --- | --- | --- | --- | --- |
| O4, most used products | ANC-M10 64; NAL-050 55; HNG-075 54 | The same products, numbers and order, but with names instead of codes | The comparison script | The script now looks up each product's code |
| O9, what to order from Karachi Fasteners | NAL-050 25; SCR-440 56 | SCR-440 56 | My answer | 100 nails are already coming, so nothing more is needed. I had raised 0 to the supplier's minimum of 25. The client doesn't want to order twice what is already on its way. The rule in oracle.md now says so |

## What this does not prove

- That real people find the app easy. That comes from the client's demo.
- How it behaves with thousands of products, or many people at once.
- Reminder emails. They are switched off, so only the waiting and recording are tested.
- That a model always picks the right tool. The evals show how often it did on that day, with that model.
