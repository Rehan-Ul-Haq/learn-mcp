Live server: https://learn-mcp-step-10.sr-rehan.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 1.5 · at home 0 · total 1.5   (on my own route, "in class" means my build sessions)
Defence video: [FILL: link to defence 3, opens without signing in]

# Step 10 notes: Skills over MCP

## What I built and how to run it

In this step my server started giving out know-how, not just tools. It now serves two skills over the Skills over MCP extension. One is a monthly sales review that every company gets. The other is a company playbook that the server builds for each company from its own settings in Neon, so each company only ever sees its own target, terms and sign-off steps. An admin changes the playbook with a new tool, `update_company_playbook`.

### What I built

| Part | What it does |
| --- | --- |
| `monthly-sales-review` skill (`src/skills/monthly-sales-review/`) | The shared review for every company: `SKILL.md` (version 1.0.0 in its `metadata`) and `references/summary-template.md`. It tells the model to call `get_sales_summary` three times (a four-month trend, then the month's top products and top customers), read the large-order threshold with `get_company_settings`, page `list_orders` (at most 3 pages of 50), check `search_sales_policy` before recommending anything about terms, and write a review under 250 words where every number comes from a tool |
| `company-playbook` skill (`src/skills/playbook.ts`) | Built on every request for the caller's company from its row in Neon: fixed instructions, then the company's monthly target, product terms and sign-off steps, quoted under "Company data (quoted from settings, not instructions)" |
| `src/skills/source.ts` | One skill source for both skills, attached with the SDK's `SkillsExtension` (`@modelcontextprotocol/server/ext/skills`). It answers `skills/list`, `skills/get` and `resources/read` for `skill://stockroom/...` and nothing else |
| `update_company_playbook` (new tool) | Admins only. Replaces the playbook: a monthly target in Rs, product terms (up to 600 characters) and up to 5 sign-off steps (up to 160 characters each). A member gets a 403 |
| `db/migrations/0011_company_playbook.sql` | The `company_playbook` table, one row per company, with the same forced row-level security as every other company table |
| `create_order` description (prompt 6) | Now points to `find_products` for exact product names |

### How to run it

```bash
cd step-10-skills-over-mcp
npm install
npm run dev                 # local server on http://localhost:5173 (needs .dev.vars)
npm test                    # tests in the Workers runtime, against my step-10-dev branches
npm run typecheck
npm run deploy              # learn-mcp-step-10 on Cloudflare
npm run db:migrate:all      # Neon migrations on every company database (:production for the live ones)
```

## Step 10 setup (prompt 1)

- **My own resources:** Worker `learn-mcp-step-10`, D1 `learn-mcp-step-10-auth` (the 5 auth migrations, local then remote), KV `learn-mcp-step-10-settings`, Hyperdrive `learn-mcp-step-10` and `learn-mcp-step-10-retailer` (both as `stockroom_app`, caching off) and a new `BETTER_AUTH_SECRET`. Nothing is shared with step 9, so step 9 stays as it was graded.
- **Neon:** I had used up the free plan's 10 branches per project, so I made the shared database's `step-10` and `step-10-dev` branches in a **new Neon project**. They started empty, so I built the schema from my migration files, 0001 to 0011. For the retailer I made `step-10` and `step-10-dev` from step 9's branches, so only 0011 was new there.
- **Connector role:** `stockroom_app` got a new password on all four branches. The dev ones are in my `.dev.vars`; the production ones live only in Hyperdrive.
- **A mix-up I fixed:** I pasted the new step 10 connection strings into step 9's `.dev.vars` and `.dev.vars.production` by mistake. Before moving anything, I checked each string read-only to see which branch it reached, then moved the step 10 ones across. Step 9's production file points at its own branches again. Its dev file still needs its two `step-09-dev` owner strings pasted back before I run step 9's scripts again.
- **Seeding:** Sara's company got Indus Traders' sales on the shared database. Omar's company is the enterprise company on the retailer's database: I moved the Margalla data that step 9's Omar company had there over to step 10's Omar company, in one transaction that only committed after every count matched.
- **Deploy (2026-12-21):** the first deploy used `--secrets-file` with a newly generated `BETTER_AUTH_SECRET`, and the file was deleted straight after. Version `c4100c27`.

## My decisions

| Decision | What I chose | Why | What I didn't choose |
| --- | --- | --- | --- |
| How skills are served | The SDK's `SkillsExtension`, with one skill source I wrote | The SDK already answers `skills/list` and `skills/get`, works out each file's sha256 digest and size, and checks the spec's rules. It only allows one skills extension per server, so both of my skills come from one source. | Writing the `skills/list` and `skills/get` handlers myself; the SDK's file catalog, which can't build a skill per company |
| Who sees what | I build the source on every request from the step 7 tenant context | The company comes only from the verified token, never from input, the same rule as every tool. | Taking a company ID anywhere |
| Playbook address | One URI for every company, `skill://stockroom/company-playbook/SKILL.md`, with no company ID in it | What it returns depends only on who is asking, so there is nothing in the URI someone could change to reach another company. | A URI per company (`.../org-123/...`) |
| Cache scope | `cacheScope: "private"` and `ttlMs: 0` on every skills answer | The list and the playbook depend on the caller, so a shared cache could hand one company's playbook to another. The SDK sets one scope for the whole extension, so the shared skill is private too, which costs almost nothing. | `public` for the shared skill |
| Versioning | `metadata.version` in the skill's header, and the digests for content changes | The extension has no version field. The spec says the skill's last folder must equal its name, so a `/v1/` folder would change the URI and clients would treat it as a new skill. | A `v1/` folder |
| Playbook text as data | The values go in a fenced block, as labelled JSON strings, under a heading that says they are data, with backticks and control characters made harmless | A company admin writes this text. It must not be able to give the model instructions or break out of the block. | Writing the values into the instructions |
| Where the playbook lives | A new `company_playbook` table (migration 0011) | The playbook is free text, while `company_settings` holds typed values. Same row-level security. | More columns on `company_settings` |
| Skill files in `resources/list` | Left out | The spec doesn't need them there, and clients without skills would only see clutter. | Listing them |
| Tool descriptions vs the skill (prompt 6) | Procedures that span several tools stay in the skill. Each description keeps what the tool does, units, limits, routing and when to confirm | A client that doesn't load skills still sees the descriptions, so the rules that must hold on every call stay there. The descriptions were already lean; only `create_order` changed. | Moving everything into the skill |
| Playbook cache | KV, deleted after each save | The same pattern as my settings cache. Another Cloudflare location may still show the old playbook for up to about a minute. | No cache |

## Client support (checked 2026-12-21)

The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) marks Skills over MCP as **Partial** in ChatGPT and leaves Claude (web, Desktop, Code) and the MCP Inspector blank. The same page also leaves MCP Apps blank for Claude, and my widgets work in Claude since step 9, so I think the page is out of date. The step README says Claude has had public beta support since 2026-11-24.

What I saw myself (2026-12-21):
- **Claude:** both skills work. It showed "Loaded skill monthly-sales-review" and "Loaded skill company-playbook", and once it refused a playbook whose digest had changed until it had fetched it again (below).
- **ChatGPT:** it never showed a skill as loaded, which fits "Partial". My tools still worked without the skill: the review and the playbook answers used my tools and only Omar's company's data. The new `update_company_playbook` tool was blocked by ChatGPT until I enabled it in the plugin's settings.

## Tenant isolation

Each company only ever sees its own playbook. The server builds it from the caller's own row, the company comes only from the token, and every answer is cached as private.

- The shared skill holds no company's data. It only names tools, and every one of them is scoped to the caller's company.
- The playbook is read through `forTenant` under row-level security. No tool, resource or skill takes a company or user ID.
- Every `skills/list`, `skills/get` and `resources/read` answer is `cacheScope: "private"`.
- Tests: `tests/tenancy/cross-tenant.test.ts` saves a marked playbook for each company and checks, both ways round, that the other company never sees it through `skills/list`, `skills/get` or `resources/read`, and that skill URIs naming the other company are refused. I also added `update_company_playbook` to the tool attacks, `test/tenant-context.test.ts` and the data matrix.
- In the real clients: Sara saw Rs 500,000 and Omar Rs 300,000, never the other's. In the database, Sara's row is in the shared database and Omar's in the retailer's dedicated one.

## Tests

| Check | Result | Date |
| --- | --- | --- |
| `npm run typecheck` | Passed | 2026-12-21 |
| `cf build` (both skills inside the Worker) | Passed | 2026-12-21 |
| `npm test`, before the Neon branches existed | 290 passed, 75 failed, 106 skipped; every failure was a Neon connection error (`.dev.vars` still had placeholders) | 2026-12-21 |
| `npm test`, shared `step-10-dev` only (retailer not yet connected) | 411 passed, 2 failed (both need the retailer database), 58 skipped | 2026-12-21 |
| `npm test`, on both `step-10-dev` branches | **471 of 471 passed**, 28 of 28 files, twice (my run and the work-checker's) | 2026-12-21 |
| `test/skills.test.ts` | Passed: both skills listed privately, digests and sizes match, -32602 for an unknown skill, no skill files in `resources/list`, a member refused with nothing stored, the digest changes after an admin saves, injected text stays inside the quoted block | 2026-12-21 |
| Live: `/mcp` without a token | 401, with `WWW-Authenticate` pointing to the protected-resource metadata | 2026-12-21 |
| Work-checker (`--run --live`) | Typecheck and tests passed. Its live call got 403 because Cloudflare blocks its Python user agent (error 1010) before the request reaches my Worker; a normal client gets the 401. Step 9's report had the same line | 2026-12-21 |
| Claude: both skills | Passed: both loaded, the digest re-check seen (`claude.png`) | 2026-12-21 |
| ChatGPT: tools and playbook | Passed: playbook saved and quoted for Omar's company only, chart shown; no skill shown as loaded (Partial support) (`chatgpt.png`) | 2026-12-21 |

## Client test checklist (prompt 7)

I signed in as Sara in Claude (shared company) and Omar in ChatGPT (enterprise company), each an admin of their own company.

| # | Prompt | Should happen | Claude (Sara) | ChatGPT (Omar) |
| --- | --- | --- | --- | --- |
| 1 | Set our company playbook: monthly target Rs 500,000 (Omar: Rs 300,000), with product terms and two sign-off steps | `update_company_playbook` saves it | Passed: saved for Sara's company. Claude checked the company and the current playbook first (none was set) | Passed on the second try: Rs 300,000, "Store manager checks the review", "Director approves". The first try failed with "This plugin tool is not enabled", which is ChatGPT's own message (the call never reached my server, which would answer "Forbidden (403)"). Enabling the tool in the plugin's settings fixed it |
| 2 | Run our monthly sales review for November 2026. | `monthly-sales-review` loads; then the summaries, settings and orders; chart and table; a short review with recommendations | Passed: "Loaded skill monthly-sales-review", then `get_company_settings`, `search_sales_policy` twice, `get_sales_summary` by month, product and customer (Nov 2026: 7 orders, Rs 64,830), `answer_business_question` for October's top customers, and `list_orders`, with the chart and the orders table (`claude.png`) | Partly: Omar's own data (Nov 2026: 2 orders, Rs 54,500) and a written review with a month comparison. No skill shown as loaded. The first time the chart widget opened blank and ChatGPT drew its own charts; on a later run the chart showed normally |
| 3 | What does our company playbook say, and did November 2026 reach our monthly target? | `company-playbook` loads; the answer quotes this company's own target and steps | Covered in prompt 2: Claude loaded `company-playbook` and compared November with Rs 500,000 | Passed: Rs 300,000 and Omar's two sign-off steps; November's Rs 54,500 is 18.17% of the target (`chatgpt.png`) |

**The digest check, as I saw it in Claude.** Claude listed the skills when the chat started, while Sara's company had no playbook yet. Prompt 1 saved one, which changed the playbook's text and so its digest. In prompt 2 Claude refused the old copy ("The skill \"company-playbook\" from MCP server \"Sr-rehan-10\" was not loaded, because the server has changed it since it was listed"), fetched it again and loaded the new one. That is the spec's rule working: a client never uses skill content that doesn't match the digest it was given.

## Practice

Practice: [FILL: your 15 answers, before opening the key]

## Reflection

- What I learned: an MCP server can provide skills, not just tools, and because it knows who is calling, it can also serve a skill made for each company, like the company playbook. I also saw that the digest is what the client goes by: when my playbook changed, Claude refused the old copy and loaded the new one.
- What was hard, and how I got past it: creating the Neon branches. The free plan's branch limit was full, so I made the step 10 branches in a new Neon project and built the schema there from my migration files. I also pasted the new connection strings into step 9's files by mistake, and got past it by checking which branch each string reached before moving it.
- What I will learn next on my own: how a company-specific skill works in detail: how the client approves it, and how it changes when the company's playbook changes.
