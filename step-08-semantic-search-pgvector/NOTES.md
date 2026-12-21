Live server: https://learn-mcp-step-08.sr-rehan.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 4 · at home 1 · total 5   (on my own route, "in class" means my build sessions; at home, the book lessons 19.13 to 19.16 and field guide F4)
Defence video: not done

# Step 08 notes: search by meaning with pgvector

## What I built and how to run it

### What I built

The step 7 sales server can now answer questions about each company's own documents, not only its tables, and cite the rule it used.

| Part | What it does |
| --- | --- |
| Migration 0009 | Turns on pgvector, and adds `policy_documents` and `policy_passages` (one row per rule, with its line and a 1,024-number embedding) plus a description for every product, all under forced row-level security |
| Migration 0010 | HNSW indexes for later, when the tables grow |
| `search_sales_policy` | Finds the three rules closest in meaning for the signed-in company, with document, line and similarity, or abstains below 0.52 |
| `find_products` | Finds products by what they are for, from their descriptions |
| `add_policy_document` | Admins add or replace a document; each numbered rule becomes a searchable passage |
| `npm run embed` | Loads the policies and product descriptions for one company, embedded by bge-m3 |
| `evals/retrieval.json` and `npm run eval:retrieval` | Twelve questions that measure the search; CI runs them on every push |

I also moved this step from Wrangler to the Cloudflare CLI (`cloudflare.config.ts`, built with Vite).

### How to run it

On your own `step-08-dev` branches (one in the shared Neon project, one in the retailer's):

```
npm ci
cp .dev.vars.example .dev.vars            # fill in both dev owner strings and a new BETTER_AUTH_SECRET
npm run db:migrate:all                    # migrations 0001 to 0010, on both databases
npm run db:connector-password             # the connector's password, written into .dev.vars
npm run db:connector-password -- HYPERDRIVE_RETAILER
npm run db:seed -- retailer_test HYPERDRIVE_RETAILER   # the dedicated test company (from step 7)
npm run embed:test-fixtures               # the companies the tests search, with the test embedder
npm test
npm run eval:retrieval                    # what CI runs
npm run dev                               # the local server, at http://localhost:5173/mcp
```

On a fresh database, `npm test` needs the last two setup lines: without `embed:test-fixtures` the data matrix stops with "Load the search test fixtures first", and without the `retailer_test` seed the cross-tenant tests have no dedicated company to attack.

The real model: put `WORKERS_AI_ACCOUNT_ID` and `WORKERS_AI_API_TOKEN` (a token with Workers AI permission) in a git-ignored `.dev.vars.ai`, then:

```
npm run eval:retrieval -- --model bge-m3  # the measured run
npm run embed -- <companyId> [HYPERDRIVE_RETAILER] [indus|margalla]
```

Production is in [Production setup](#production-setup-prompt-8) below.

### Tests

All on 2026-12-21, against my own `step-08-dev` branches (shared and retailer):

| Check | Result |
| --- | --- |
| `npm test`, twice in a row | **428 of 428** both times (25 files, including the cross-tenant suite against real Postgres on both tiers) |
| An earlier full run | 8 failures, all dropped connections to Neon with no Postgres error code; the six files ran again clean (165 of 165) |
| `npm run eval:retrieval` (test embedder) | 10 of 10 found, 2 of 2 abstained |
| CI, "step-08 retrieval" on GitHub | passed (run 50758956478) |
| `npm run eval:retrieval -- --model bge-m3` | 9 of 10 found, 2 of 2 abstained, at threshold 0.52 |
| `npm ci` and `npm run typecheck` on a clean copy of the `step-08-done` tag | both clean |
| After moving the Worker's address into `cloudflare.config.ts` | the config loads in the tests (36 of 36 database-free tests), a deploy build still uses the live URL, and `npm run dev` now advertises `http://localhost:5173` |

## My decisions

- **Vectors stay in Neon**, in the same rows as the company, so the row-level security I already trust protects them too. No separate vector database.
- **One model for everything.** Every embedding records the model that made it, and a search only compares rows from its own model.
- **Threshold 0.52**, measured with the question set (below), not guessed.
- **No hybrid search**: it didn't improve the question set.
- **Iterative scan** in both search tools, because one shared HNSW index can hand a company too few rules (measured below).
- **The demo companies are test data.** They are loaded with the test embedder, and my real companies with bge-m3.
- **The Worker's own address comes from `cloudflare.config.ts`, by mode**: `http://localhost:5173` during `npm run dev`, the live URL when built for deploy. Under Wrangler, `.dev.vars` set it locally; `cf dev` doesn't take it from there, so at first my local server sent sign-in to the live one. I found it while checking these notes.

What Claude proposed that I changed or refused:

- **Embedding product names with their descriptions** (so "950g" and "5L" questions would work): refused. The step README says products are found by meaning from their descriptions, and sizes and codes are a job for search by words, added only if the question set shows it helps. It's a known limit, below.
- **Letting question indus-5 accept either of two credit rules**, after bge-m3 ranked the other one first: refused. The README gives each question one expected rule, and changing the label after seeing the result would only hide a weak spot. So I record 9 of 10.
- **Threshold 0.50 or 0.52:** Claude gave me both; I chose 0.52, the midpoint between the off-topic and the weakest real scores, for room on both sides.
- **Moving the `step-08-done` tag** after fixing these notes: not done. A moved tag costs marks; new evidence goes on `main`.

## Retrieval: the question set (prompt 7)

`evals/retrieval.json` has twelve questions, six per company: five the policies answer, each with the one rule that must come back in the top three, and one off-topic question that must abstain. `npm run eval:retrieval` runs it.

### The threshold I chose: 0.52 for bge-m3

| Model | Threshold | Found in the top three | Abstained when it should |
| --- | --- | --- | --- |
| `@cf/baai/bge-m3` (the real model, measured on my computer) | **0.52** | 9 of 10 | 2 of 2 |
| `test-lexicon-v2` (the test embedder, run in CI) | 0.3 | 10 of 10 | 2 of 2 |

How I chose it: I ran the set with bge-m3 at every threshold from 0.30 to 0.80.

| Threshold | Found | Abstained |
| --- | --- | --- |
| 0.45 | 9 | 0 (both off-topic questions got an answer) |
| 0.50 to 0.55 | 9 | 2 |
| 0.60 | 6 | 2 (real answers start being cut) |

The off-topic questions scored at most **0.48**, and the weakest expected rule **0.57**. Any threshold between them works. 0.52 is the midpoint, so it has room on both sides: the book's starting value, 0.50, was only 0.02 above the off-topic questions.

A limit I know about: I chose the threshold from the same twelve questions I measure it with, so the numbers flatter it a little. When the policies or the questions grow, I run the set again and check the gap is still there.

### The one miss: indus-5

"Can a new shop buy on credit straight away?" expects credit terms, line 5 ("A new customer pays cash on delivery for their first three orders"). bge-m3 ranked line 6 first instead ("After three orders paid on time, a customer may apply for credit…"), and line 5 didn't make the top three. Line 6 answers the question too, but the step README gives each question one expected document and line, and changing the label after seeing the result would only hide a weak spot. So I kept it and record it here as 9 of 10.

### The test embedder needed a new version

With the first word list, CI's run scored 7 of 10 and 1 of 2, and no threshold could separate them. The causes were in the word list, not the search: "brand-new" wasn't read as "new", "days" in "days of annual leave" matched "due within 30 days", and "stapler" and "paper" were one idea, so a stapler question found the paper rule. I fixed the list and renamed it `test-lexicon-v2`, because the same text now gets different numbers, and a search must never compare numbers from two versions. Then I reloaded the test companies (`npm run embed:test-fixtures`).

The test embedder proves the wiring (splitting, line numbers, ranking, the threshold rule): CI fails if any of those breaks. It doesn't prove the search is good, because I built its word list with these questions in view. The bge-m3 run is what shows quality.

### Search by words beside search by meaning

I tried Postgres full-text search (search by words) and hybrid search (both lists merged by reciprocal rank fusion, as in book lesson 19.14):

| | By meaning | By words | Hybrid |
| --- | --- | --- | --- |
| The ten policy questions, found in the top three | 9 | 6 | 9 |
| "Do we have the 950g pack?" | missed | #1 | #1 |
| "Is the 800g salt in stock?" | #1 | #1 | #1 |
| "Do we sell anything in a 5L bottle?" | missed | #1 | #1 |

Hybrid search didn't improve the question set (it fixed indus-5 and lost margalla-5), so I didn't add it. Product sizes are a known limit: they are only in product names, and `find_products` searches the descriptions, so "950g" and "5L" questions miss. If customers search that way, the next step is to add size and code questions to the question set and measure hybrid search again.

### What surprised me

- A number in the question pulls the wrong rule up. "Can I give a new shop 8% off?" ranked the regular-customer rule ("up to 8% off") above the new-customer rule (5%). Search by meaning doesn't compare amounts (book lesson 19.14). The model gets both rules, and must read them.
- The scores sit close together. Real answers scored 0.57 to 0.79, and unrelated questions up to 0.48. That is why a threshold has to be measured, not guessed.

## Indexes, EXPLAIN and cost (prompt 8)

### Does a search use a vector index at this size? No, and it shouldn't

`EXPLAIN ANALYZE` of `search_sales_policy`'s query, as the connector, for one of my companies, with a real bge-m3 question:

| | Plan | Time |
| --- | --- | --- |
| Before any vector index | `Seq Scan` on `policy_passages` (60 rows on the branch; 45 removed as other companies'), then `top-N heapsort` of this company's 15 | 0.24 ms |
| After adding HNSW (migration 0010), Postgres choosing | the same `Seq Scan` | 0.32 ms |
| HNSW available, seq scans and bitmap scans turned off | `Index Scan using policy_passages_pkey`: Postgres still prefers the primary key (it starts with `org_id`), fetches only this company's 15 rules and sorts them exactly | 0.24 ms |

At about 15 rules per company, comparing them all is exact and takes a fraction of a millisecond. Postgres won't use HNSW even when pushed. The index starts to matter at many thousands of rules per search, when comparing them all gets slow.

### The catch in a shared HNSW index, measured

My notes below predicted it, so I tested it on a throwaway database big enough to show it: 20 companies with 200 passages each, the index forced.

| Search for one company | Rules returned |
| --- | --- |
| HNSW, no iterative scan (the default) | **0 of 3** |
| HNSW, `hnsw.iterative_scan = strict_order` | 3 of 3 |
| Exact, no index | 3 of 3 |

Without iterative scan, the index handed over its 40 nearest rows from all companies. None were this company's, so the filter removed them all and the tool would have said "not covered" when the policies do cover it. Nothing leaks either way. So migration 0010 adds the HNSW indexes, and both search tools now run `SET LOCAL hnsw.iterative_scan = strict_order` in their transaction before searching. `LOCAL` means it ends with the transaction, so it can't carry over to another request on a pooled connection. A test checks both tools do it, because at the dev branch's size no search can show the difference.

### What it costs, per thousand passages

| | Measured or quoted | Per 1,000 passages |
| --- | --- | --- |
| Embedding | 4,100 bytes each (`pg_column_size`) | about 4.1 MB |
| Rule text | about 89 bytes each | about 0.1 MB |
| HNSW index | 491,520 bytes for 60 rules: one 8 KB page per rule at 1,024 numbers | about 8.2 MB |
| **Storage in all** | | **about 12.5 MB** (about 12.5 GB per million, against the book's "about 4 GB per million before the index") |
| Workers AI, embedding them | bge-m3 costs 1,075 neurons per million input tokens; a rule of about 88 characters is roughly 22 tokens (my estimate: about 4 characters per token) | **about 24 neurons**, so the free 10,000 neurons a day cover about 400,000 passages a day. Beyond that, on Workers Paid, $0.011 per 1,000 neurons: about $0.0003 per 1,000 passages |
| Workers AI, each question | roughly 12 tokens | about 0.013 neurons, so roughly 770,000 questions a day within the free allowance |

Embedding is close to free. The real cost is storage, and most of it is the index, not the text. Loading the policies is a one-time cost, paid again only when a document changes or the model changes (then everything is embedded again, because two models' numbers can't be compared).

## Testing in Claude and ChatGPT (prompt 8, 2026-12-21)

Two companies on the live server, each a new sign-up on step 8's own sign-in database:

| Who | Client | Company | Data and policies | Where its data lives |
| --- | --- | --- | --- | --- |
| Me (the Sara role) | Claude | Panaversity Org's company | Indus Traders' (new customers: at most 5% off) | the shared database, row-level security |
| Omar | ChatGPT | Omar's company | Margalla Supplies' (new customers: up to 10% off) | the retailer's own database (enterprise tier) |

| Prompt | Claude, my company | ChatGPT, Omar's company |
| --- | --- | --- |
| "A shop ordering from us for the first time wants 8% off. Can I agree to that?" | **No**: at most 5% (Discounts, line 6). It also cited the 8% rule as for regular customers only (line 7), and cash on delivery for the first three orders (Credit terms, line 5) | **Yes**: up to 10% on a first order (Discounts, line 6), and anything above needs the managing director (line 9) |
| A question the policies don't cover | "Annual leave": **abstained**, said the sales policies don't cover it, and suggested asking HR | "Delivery on Sundays": **abstained**, and suggested confirming with a manager |
| A product by what it is for | "Getting grease off pots and pans": Dishwashing Liquid 500ml | "Something to fasten loose sheets of paper together": Stapler |

What I saw:

- **The same question got each company's own rule**, cited by document and line, from two clients, two tiers and two databases.
- **The 8% trap from prompt 7 didn't fool the model.** Search by meaning ranks the regular-customer "8%" rule high, but the tool returns both rules, and Claude read both and answered from the right one. That is why the tool returns up to three rules, not one.
- **Product search returns weaker matches too.** For "grease off pots and pans", the other products above the threshold were cooking oils, ghee and saffron ("grease" is close to "oil" in meaning). Claude picked the right one and said so. Product search uses the same 0.52 threshold as the policies, measured only on policy questions: product questions in the question set would show whether it needs its own.

Screenshots: `claude.png` and `chatgpt.png` in this folder. ChatGPT doesn't show which tool it called (checked 2026-12-21): expanded, "Worked for…" shows only a short label such as "Checking Sunday Delivery Policies". The answers show the tools ran: they cite Margalla's own rules by line (Discounts, lines 6 and 9) and name the Stapler from the catalog, none of which ChatGPT could know otherwise. Claude shows each tool call by name.

## Production setup (prompt 8)

- **Neon:** branch `step-08` from `step-07` in both projects; migrations 0009 and 0010 applied to both (`npm run db:migrate:all:production`).
- **Hyperdrive:** `learn-mcp-step-08` and `learn-mcp-step-08-retailer`, both as the connector role `stockroom_app` with query caching off. `npm run db:connector-password:production` wrote each request with a new password into `hyperdrive.json`, I ran `npx cf hyperdrive create` myself, and deleted the file.
- **The auth secret:** the first deploy was refused, because a new Worker can't be given a secret in advance. I generated a new `BETTER_AUTH_SECRET` into a git-ignored file, deployed with `--secrets-file`, and deleted the file. It's set once: a new one would sign everyone out.
- **New sign-ups:** step 8 has its own D1 database, so both accounts are new, with new company IDs. Omar's company is a row in its `tenants` table (`enterprise`, `HYPERDRIVE_RETAILER`).
- **Omar's database:** the retailer's `step-08` branch still held Omar's old step 7 company, and the seed script refuses a dedicated database with another company's rows. I deleted those rows from the step 8 copy only (step 7's branch keeps them), then copied Margalla Supplies' data across from the shared database, because the dedicated database has no demo companies to copy from.
- **Embedding:** `npm run embed:production` for both companies with bge-m3. The first run lost its connection to Neon partway through; the transaction was undone and nothing half-saved was left, so running it again was safe.

## Lessons collected along the way

- **Embed before the transaction, not inside it** (prompt 6, `add_policy_document`). Calling the AI model can take a second or two. If that happens inside the database transaction, the transaction sits open the whole time, holding a pooled connection and locking the rows it has changed. So I make the embeddings first, then open `forTenant` only to delete the old document and save the new one. If the model fails, the database hasn't been touched yet.
- **What HNSW is** (prompt 8). An index that works like a map of roads between rules, each rule linked to its nearest neighbours in meaning, in layers like motorways, main roads and streets. A search follows the roads that get closer to the question, so it checks only a small part of the rules. It's fast on millions of rows, but approximate: it can miss a true closest rule now and then.
- **One shared index searches first and filters second** (prompt 8). Without an index, Postgres filters by company first and compares the question with every Indus rule: exact, and instant at about 15 rules. With one HNSW map for all companies, Postgres takes the 40 closest rows from every company and only then drops the ones that aren't Indus's. Sara could get 1 rule, or none and a wrong "not covered". Nothing leaks, but the answer is worse. What confused me at first: I thought an index meant "more work"; it actually means less work, done on the wrong pile.
- **My idea: one map per company, through partitioning** (prompt 8). Split `policy_passages` by company, each part with its own HNSW map. Postgres opens only Sara's company's part, then searches only Indus's map, so all its candidates are Indus's. It's worth it only for a big company. Small companies need no index, and a company that wants full separation gets its own database (step 7).
- **What I will learn next on my own:** build a partitioned `policy_passages` on a throwaway Neon branch with thousands of fake passages for one company, and compare `EXPLAIN`, speed and the question set's scores with and without the per-company index. Also try pgvector's iterative scan.

## Practice

Practice: not taken yet. I will answer the fifteen practice questions with the practice-questions skill, before opening the key, and put my answers here.

## Reflection

- **What I learned:** I thought Neon would make the embeddings, because that's where they are stored. It doesn't: bge-m3 on Workers AI turns each rule into 1,024 numbers, and Neon only keeps them and finds the closest ones, with the same row-level security as my orders. I also learned the threshold is not a guess. I measured it: my weakest real answer scored 0.57 and an off-topic question 0.48, so I picked 0.52.
- **What was hard, and how I got past it:** the Cloudflare API token. I kept asking why I need it if my data is in Neon, and then it failed with "Authentication error". What helped was seeing when the model is used: once when I load the rules from my laptop (that needs the token), and on every question inside the Worker (that uses the AI binding, no token). The error was my wrong account ID, not the token.
- **What I will learn next on my own:** I want to try my own idea: split `policy_passages` by company on a throwaway Neon branch, load thousands of fake rules for one company, and compare `EXPLAIN`, speed and the question set with one shared HNSW index against one index per company.
