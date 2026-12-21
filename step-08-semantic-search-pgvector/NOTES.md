**Live MCP URL:** https://learn-mcp-step-08.sr-rehan.workers.dev/mcp

# Step 08 notes: search by meaning with pgvector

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

## Testing in Claude and ChatGPT (prompt 8)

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

Screenshots: `claude.png` and `chatgpt.png` in this folder.

## Production setup (prompt 8)

- **Neon:** branch `step-08` from `step-07` in both projects; migrations 0009 and 0010 applied to both (`npm run db:migrate:all:production`).
- **Hyperdrive:** `learn-mcp-step-08` and `learn-mcp-step-08-retailer`, both as the connector role `stockroom_app` with query caching off. `npm run db:connector-password:production` wrote each request with a new password into `hyperdrive.json`, I ran `npx cf hyperdrive create` myself, and deleted the file.
- **The auth secret:** the first deploy was refused, because a new Worker can't be given a secret in advance. I generated a new `BETTER_AUTH_SECRET` into a git-ignored file, deployed with `--secrets-file`, and deleted the file. It's set once: a new one would sign everyone out.
- **New sign-ups:** step 8 has its own D1 database, so both accounts are new, with new company IDs. Omar's company is a row in its `tenants` table (`enterprise`, `HYPERDRIVE_RETAILER`).
- **Omar's database:** the retailer's `step-08` branch still held Omar's old step 7 company, and the seed script refuses a dedicated database with another company's rows. I deleted those rows from the step 8 copy only (step 7's branch keeps them), then copied Margalla Supplies' data across from the shared database, because the dedicated database has no demo companies to copy from.
- **Embedding:** `npm run embed:production` for both companies with bge-m3. The first run lost its connection to Neon partway through; the transaction was undone and nothing half-saved was left, so running it again was safe.

## Lessons collected along the way

- **Embed before the transaction, not inside it** (prompt 6, `add_policy_document`). Calling the AI model can take a second or two. If that happens inside the database transaction, the transaction sits open the whole time, holding a pooled connection and locking the rows it has changed. So I make the embeddings first, then open `forTenant` only to delete the old document and save the new one. If the model fails, the database hasn't been touched yet. Rule 25 in [learning/learning.md](../learning/learning.md#the-design-rules-i-will-reuse).
- **What HNSW is** (prompt 8). An index that works like a map of roads between rules, each rule linked to its nearest neighbours in meaning, in layers like motorways, main roads and streets. A search follows the roads that get closer to the question, so it checks only a small part of the rules. It's fast on millions of rows, but approximate: it can miss a true closest rule now and then.
- **One shared index searches first and filters second** (prompt 8). Without an index, Postgres filters by company first and compares the question with every Indus rule: exact, and instant at about 15 rules. With one HNSW map for all companies, Postgres takes the 40 closest rows from every company and only then drops the ones that aren't Indus's. Sara could get 1 rule, or none and a wrong "not covered". Nothing leaks, but the answer is worse. What confused me at first: I thought an index meant "more work"; it actually means less work, done on the wrong pile.
- **My idea: one map per company, through partitioning** (prompt 8). Split `policy_passages` by company, each part with its own HNSW map. Postgres opens only Sara's company's part, then searches only Indus's map, so all its candidates are Indus's. It's worth it only for a big company. Small companies need no index, and a company that wants full separation gets its own database (step 7). Rule 26 in [learning/learning.md](../learning/learning.md#the-design-rules-i-will-reuse).
- **What I will learn next on my own:** build a partitioned `policy_passages` on a throwaway Neon branch with thousands of fake passages for one company, and compare `EXPLAIN`, speed and the question set's scores with and without the per-company index. Also try pgvector's iterative scan.

## Reflection

- **What I learned:** search by meaning needs two separate things: a model to turn text into numbers (bge-m3 on Workers AI), and Neon to keep the numbers and find the nearest ones, under the same row-level security as the orders. The question and the rules must come from the same model, and the threshold must be measured, because a real answer scored 0.57 while an off-topic question scored 0.48.
- **What was hard, and how I got past it:** I couldn't see why a Cloudflare token was needed when the vectors live in Neon, and the token then failed with "Authentication error". Drawing the two moments (loading rules from my computer with a token, answering questions inside the Worker with a binding) made it clear, and the error turned out to be the wrong account ID, not the token.
- **What I will learn next on my own:** split `policy_passages` by company on a throwaway Neon branch with thousands of fake rules for one company, and compare `EXPLAIN`, speed and the question set's scores with one HNSW index for everyone, iterative scan on, against one index per company.
