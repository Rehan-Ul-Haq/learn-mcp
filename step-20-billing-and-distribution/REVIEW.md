# Review rules: what every release is checked against

> **Approved by me on 2026-12-25.** A change to these rules needs my approval again.

Claude reviews a release against these rules and writes down what it finds. I decide whether it goes to production.

## What a finding is worth

| Level | Meaning | What happens |
| --- | --- | --- |
| **Blocking** | It could show one company's data to another, leak a secret, give someone rights they shouldn't have, lose or change data, or break production. Or a required check failed or wasn't run | No release until it is fixed and checked again |
| **Important** | Wrong or risky, but none of the above | Fixed before the release, or I accept it in writing, with the reason and a date |
| **Minor** | Wording, tidiness, a small improvement | Can wait. It is written down |

- **If the level is in doubt, use the higher one.**
- **Only I can accept a finding.** A blocking one can't be accepted, only fixed.
- **Every finding says** where it is (file and line, or the check that failed), what could go wrong, and how it was checked. "Looks fine" is not a result.

## The rules

### 1. It does what the approved plan says, and nothing else

- Every change since the last release is listed and matched to [plan.md](plan.md), to a finding, or to a line in [CHANGELOG.md](CHANGELOG.md).
- A change that matches none of them is at least **important**. If it touches data, sign-in or permissions, it is **blocking**.
- If the work had to leave the plan, plan.md says what changed and why, and I approved that. Until I have, it is **blocking**.

### 2. Tenant isolation, permissions and secrets

- The company comes only from the verified token. Membership and role are read again on every request, and again before each consequential step of background work.
- Every new or changed query names its company and runs through `forTenant()`. New tables have row-level security, forced.
- Every tool asks for the smallest scope that works. Tools that delete, replace, publish or spend ask for confirmation.
- Staging and production share no database, namespace, queue, secret or address (`npm run build:environments`).
- No secret is in a file git would commit, in a build, in a log line or in an error (`npm run check:secrets`).
- **Any failure in the cross-tenant suite, or any sight of another company's data, is blocking. No exceptions.**

### 3. The rules in ARCHITECTURE.md

- `npm run check:architecture` passes. Exit code 1 or 2 is **blocking**.
- The diff is also read against the rules, because the script only searches text.
- A rule and the code it governs never change in the same commit. If they did, it is **blocking**.

### 4. Tool schemas, descriptions and annotations

- Inputs are strict: required fields, enums and length limits. No tool takes a company or user ID (**blocking**).
- The description says what the tool does, when to use it and when not to, and matches what the code does now.
- `readOnlyHint` and `destructiveHint` are true to the code. A tool that changes something but says it only reads is **blocking**.
- No output field that clients already use is removed or renamed without a transition. A field that is no longer always there counts as a change, and is in the changelog.
- After a change to a description, the evals ran again on it.

### 5. VERIFICATION.md matches the commit being released

- It names the commit, and that commit is what staging runs and what production will get, from the same CI run.
- All four levels ran on that commit: source code, tests and evals, the browser check and the oracle.
- It says what failed, what changed, and what it does not prove.
- If any code changed after the checks, the affected checks ran again. Out of date is **blocking**.

## The result

At the end of a review, this goes in [RELEASE.md](RELEASE.md) under "Release record":

| # | Level | Rule | Where | What could go wrong | Decision |
| --- | --- | --- | --- | --- | --- |
