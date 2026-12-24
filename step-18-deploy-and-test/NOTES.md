Live server: not deployed yet (will be https://learn-mcp-step-18.stockroom-16.workers.dev/mcp)
Route: FDE Hackathon
Hours: total ___
Defence video: ___

# Step 18 notes: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT

## What I built and how to run it

(to write)

## My decisions

- **The shared database gets a new Neon project.** The one I made for step 14 had 9 of the free plan's 10 branches, and this step needs at least two more. A new project starts empty, so step 17's schema and data are copied in.
- **Step 17's evidence stayed in step 17.** I copied the code, `SECURITY.md`, `ARCHITECTURE.md`, `OBSERVABILITY.md`, the eval cases and the oracle, but not the screenshots, the results or `VERIFICATION.md`. Those describe step 17's server, so this step has to earn its own.
- **Step 17's IDs came out straight after the copy**, so this step could never touch step 17's data.

## Setup and resources

- **Cloudflare:** the same third account as steps 16 and 17.
- **My own resources:** D1 `learn-mcp-step-18-auth` (migrations applied locally and remotely), KV `learn-mcp-step-18-settings`, and four queues: order imports and events, each with a dead-letter queue. The Workflow and the Durable Object are created on deploy.
- **Secrets:** a fresh `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` in `.dev.vars`, not step 17's.
- **Neon:** the shared `step-18` and `step-18-dev` branches are in a new project. The migrations built the schema, and step 17's rows were copied in. The retailer's two branches came from step 17's, data included. All 19 tables match step 17's on all four databases. The connector role has a new password on both dev branches.
- **Hyperdrive:** still to do.

## Tests

| What | How | Result | Date |
| --- | --- | --- | --- |
| Typecheck after the copy | `npm run typecheck` | clean | 2026-12-24 |
| Architecture check | `npm run check:architecture` | every rule holds | 2026-12-24 |
| Unit tests | `npm run test:unit` | 16 files, 310 passed, the same as step 17 | 2026-12-24 |
| Retrieval questions | `npm run eval:retrieval` | 10 of 10 found, 2 of 2 abstained | 2026-12-24 |
| Neon copy | row counts and a checksum of every table, against step 17 | all 19 tables and all 17 migrations match, on all four databases | 2026-12-24 |
| Integration tests on the new branches, before any code change | the integration suite, in two halves at the same time | 41 files, 606 passed, the same as step 17 | 2026-12-24 |

## Practice

Practice: not done yet

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
