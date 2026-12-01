# Step 02 notes: designing good tools

**Live MCP URL:** https://learn-mcp-step-02.sr-rehan.workers.dev/mcp

Stockroom's account notes as four MCP tools: `list_notes`, `get_note`, `create_note` and `delete_note`. The notes are stored in Workers KV (binding `NOTES`), never in the Worker's memory. The server runs as the Worker `learn-mcp-step-02`, alongside step 01. There's no sign-in yet (that comes in step 4), so I only use made-up data.

## What's in this folder

| File | What it does |
| --- | --- |
| `src/index.ts` | Worker entry point, unchanged from step 01: `createMcpHandler` is created once and serves only `/mcp` |
| `src/server.ts` | `createServer()` builds a fresh `McpServer` for every request, reads the `NOTES` binding from `cloudflare:workers` and registers the four tools |
| `src/notes/store.ts` | All KV access: list, get, create and delete, the note ID format and the KV metadata |
| `src/notes/schemas.ts` | Shared Zod schemas for the inputs and outputs, with a `.describe()` on every field |
| `src/tools/list-notes.ts` | `list_notes`: newest first, `limit` 1–50 (default 20), `cursor` for paging; returns summaries without the note text |
| `src/tools/get-note.ts` | `get_note`: one note in full by `id`; an unknown ID returns an error that points to `list_notes` |
| `src/tools/create-note.ts` | `create_note`: `title` (one line, 1–100 characters), `body` (1–4000), `kind` (enum, default `general`), optional `account` (one line, 1–80); returns the new note's summary |
| `src/tools/delete-note.ts` | `delete_note`: deletes one note by `id`, marked destructive |
| `src/examples/bad-create-note.ts` | A deliberately bad `save` tool for comparison. Never registered or deployed |
| `bad-vs-good-tool.md` | Why `create_note` gets called correctly more often than `save` |
| `test/notes.test.ts` | Tool list, annotations, result shapes, the full create/read/list/delete cycle, 20 concurrent creates and schema rejections |
| `test/bad-tool.test.ts` | Runs the bad and good tools side by side to back up `bad-vs-good-tool.md` |
| `wrangler.jsonc` | Worker name, `compatibility_date` and the `NOTES` KV binding |

## The tools at a glance

| Tool | readOnly | destructive | idempotent | openWorld |
| --- | --- | --- | --- | --- |
| `list_notes`, `get_note` | ✅ | ❌ | ✅ | ❌ |
| `create_note` | ❌ | ❌ | ❌ | ❌ |
| `delete_note` | ❌ | ✅ | ✅ | ❌ |

Every tool returns `structuredContent` (matching its `outputSchema`) plus a short text summary. Errors return `isError` with a next step and are never thrown.

## Run, test and deploy

```bash
cd step-02-tool-design
npm install
npm run dev          # http://localhost:8787/mcp, with a local copy of KV
npm run typecheck    # wrangler types && tsc
npm test             # 9 tests, inside the Workers runtime
npm run deploy
```

The KV namespace was created once with `npx wrangler kv namespace create learn-mcp-step-02-notes`, and its ID is in `wrangler.jsonc`.

## Testing in Claude and ChatGPT

I connected the server the same way as in step 01 (a custom connector in Claude with no sign-in, and a custom MCP server under ChatGPT Plugins with no authentication). These prompts check that the model picks the right tool, sent in order in a new chat:

1. "Log this for the team: I just got off the phone with Ali at Karachi Foods…" → `create_note`, kind `call`
2. "Remind the team to send Lahore Mart their revised invoice next Tuesday. Put it in our notes." → `create_note`, kind `follow_up`
3. "Save me some time: what follow-ups do we still have open?" → `list_notes`, not `create_note`
4. "What exactly did Ali from Karachi Foods ask for? I need the full details…" → `list_notes`, then `get_note`
5. "The Karachi Foods call note is out of date now, so please delete it." → `list_notes`, then `delete_note`, after a confirmation

**Claude (`claude.png`).** I asked Claude to mark the Karachi Foods item done. There is no edit tool and no status field, so Claude first checked which note I meant. It then called `create_note` for a new "Done: …" note on the Karachi Foods account that cites the original note's ID, rather than deleting the original. It also explained this, and offered to delete the original only if I wanted. That's the behaviour the descriptions ask for: `create_note` says it "never changes an existing note", and `delete_note` is only for when the user asks to delete.

**ChatGPT (`chatgpt.png`).** To do.

## Decisions and things I learned

- **KV, not memory.** Cloudflare runs many copies of the Worker and any copy can answer the next call, so notes kept in a variable would vanish or differ between calls. The test of 20 concurrent creates proves every note comes back from KV.
- **Newest-first IDs.** KV lists keys alphabetically, so an ID starts with the milliseconds left until the year 2286 (`8203892193044-49eb87e0`). Newer notes get smaller numbers and sort first. The screenshot shows it: the "Done" note's ID is smaller than the original call note's.
- **KV metadata makes listing cheap.** Title, kind, account and date are stored as metadata, so `list_notes` is one KV call and never loads note text into the model's context. The one-line rules on title and account keep the metadata under KV's 1,024-byte limit.
- **`create_note` returns the summary, not the body.** The model just wrote the body, so sending it back would only fill its context.
- **Wrangler renamed my binding.** Creating the namespace with the config update turned on set the binding to `learn_mcp_step_02_notes`, which broke `env.NOTES` and the typecheck. I renamed it back to `NOTES` and kept the new ID. Lesson: read `wrangler.jsonc` after any command that edits it.
- **The env isn't passed to the factory.** `createMcpHandler` gives the server factory only an MCP request context, so `createServer()` reads bindings from `cloudflare:workers`.
- **Annotations are hints, not security.** Claude and ChatGPT use them to decide when to ask before running a tool, but the server still has to validate everything itself.
- **A design gap the Claude test showed.** Notes have no status, so "mark it done" means adding a second note. A follow-up's status belongs in real business data, which moves to Neon in step 5.
- **KV's list catches up later than a read.** Right after a delete, `get_note` already says the note is gone, but `list_notes` can still show it for up to about a minute, because KV caches list results. This is KV being eventually consistent. It's fine for notes, but it's a reason stronger stores come in later steps.
- **No secrets yet**, so there's no `.dev.vars` or `.dev.vars.example` in this step.

## Submission checklist status

Checked on 2026-12-01. The checklist itself is in `README.md`, which belongs to the bootcamp, so I track it here instead.

- [ ] **Fork synced with the bootcamp repo.** Not yet: the fork is 2 commits behind `panaversity/learn-mcp` (both change only the root `README.md`).
- [x] **All step 2 code in `step-02-tool-design/` and pushed.** Pushed in "step-02 done". `NOTES.md` and `claude.png` still need committing and pushing.
- [x] **No secrets committed.** There's no `.dev.vars` or `.env`, and a scan of the step's tracked files found no keys, tokens or connection strings. The KV namespace ID in `wrangler.jsonc` isn't a secret.
- [x] **Deployed to my Cloudflare account, and the `/mcp` URL works.** A live check listed all four tools and ran create, read, list and delete.
- [x] **Works in Claude.** See `claude.png`.
- [ ] **Works in ChatGPT.** Not tested yet.
- [ ] **`claude.png` and `chatgpt.png` committed.** `claude.png` is saved but not committed; `chatgpt.png` is missing.
- [x] **NOTES.md starts with the live `/mcp` URL.** Not committed yet.
- [ ] **Tagged `step-02-done` and pushed.** No tag yet. There's no `step-01-done` tag either, locally or on GitHub.
- [ ] **Submitted through the form, or my response updated.** To do after the tag.
