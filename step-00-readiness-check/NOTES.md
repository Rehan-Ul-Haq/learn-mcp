# Step 00 notes: Are You Ready? Readiness Check

Route: FDE Hackathon
Hours: in class (build sessions) 1.5 · at home 0 · total 1.5

I did the setup and the seven checks before step 01, and wrote these notes up on 2026-12-21.

## What I built and how to run it

| Item | Status |
| --- | --- |
| Fork | `https://github.com/Rehan-Ul-Haq/learn-mcp`, in sync with `panaversity/learn-mcp` on 2026-12-21 |
| Clone | Cloned with GitHub Desktop ✅ |
| Where I work with Claude | In VS Code with the Claude extension, on my local clone, not a Claude project. My instructions tell Claude never to commit or push ✅ |
| Bootcamp skills on my Claude account | ❌ Not uploaded yet under **Customize → Skills**. Claude Code in VS Code already loads them from `.claude/skills/` in my fork, and both self-tests pass there |
| Skill self-tests | work-checker `selftest`: 38 of 38 passed. practice-questions `selftest`: 29 of 29 passed (2026-12-21) |

### Tool versions

Checked on 2026-12-21.

| Tool | Version | OK? |
| --- | --- | --- |
| `node` | v26.15.1 | ✅ Upgraded on 2026-12-21 from v24.20.0, which was older than the 24.22.1 the README asks for. Set as nvm's default; step 02's typecheck and tests pass on it |
| `npm` | 11.21.3 | ✅ |
| `git` | 2.54.0 | ✅ |
| `npx cf` | 1.1.0 | ✅ (run by Claude in `step-08-semantic-search-pgvector`, where `cf` is installed) |

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | ✅ first try | Nothing needed |
| 2. The terminal | ✅ first try | Nothing needed |
| 3. Reading TypeScript | ✅ first try | Nothing needed |
| 4. HTTP, JSON and APIs | ✅ first try | Nothing needed |
| 5. SQL basics | ✅ first try | Nothing needed |
| 6. Keeping secrets safe | ✅ first try | Nothing needed |
| 7. Working with Claude in a Claude project | ✅ first try | Nothing needed |

Evidence from my fork:

- **Check 1:** this file is committed and tagged `step-00-done` by me in GitHub Desktop. Every commit in the fork is mine or the bootcamp's. One of mine, `d12010b` (1 December, step 02 notes and screenshot), carries a Claude co-author line: I asked Claude to commit it, since I had reviewed the change in VS Code. It is the only one.
- **Check 2:** the tool versions above. `echo $STOCKROOM_ENV` prints nothing in a new terminal because each terminal has its own memory. The secret added in one terminal doesn't go to the other terminal: the terminal is the boundary.
- **Check 6:** `.gitignore` keeps `.dev.vars` and `.dev.vars.*` out of git and lets only `.dev.vars.example` in. A scan of the whole history on 2026-12-21 found no committed `.dev.vars`, connection string or key.

## My decisions

- I work in VS Code with the Claude extension instead of a Claude project. The never-commit rule is in my instructions there.

## Reflection

- **What I learned:** I learnt how Stockroom works, and revised TypeScript function writing and the SQL sequence.
- **What was hard, and how I got past it:** Nothing was hard. I already knew these skills and only needed a memory refresh.
- **What I will learn next on my own:** Building MCP servers end to end.
