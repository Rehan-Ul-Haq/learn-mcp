Live server: https://learn-mcp-step-03.sr-rehan.workers.dev/mcp
Route: FDE Hackathon
Hours: 3

# Step 03 notes: resources and prompts, the other two MCP primitives

The step 2 notes server for Stockroom, now reachable three ways: the four notes **tools** (the model calls them), each note as a **resource** at `note://{id}` (the app or user attaches it), and one **prompt**, `summarize_notes` (the user picks it). Notes are still stored in Workers KV, and there's no auth yet (step 4).

## What changed since step 2

| File | What it does |
| --- | --- |
| `src/resources/notes.ts` | The `note://{id}` resource template. `resources/list` shows the newest 50 notes; `resources/read` returns one note as Markdown; a missing or malformed ID answers `-32602` |
| `src/prompts/summarize-notes.ts` | The `summarize_notes` prompt, with an optional `tag` argument. It only builds a message; the model then uses the tools and resources |
| `src/notes/store.ts`, `schemas.ts` | Notes now have `tags`: up to 5 lowercase labels, saved in the KV value and metadata. Notes saved in step 2 have none and read back as `[]` |
| `src/notes/format.ts` | One way to turn a note into text, shared by `get_note`, `list_notes` and the resource |
| `src/index.ts` | Wires `onNotesChanged` to `handler.notify.resourcesChanged()` |
| `src/tools/create-note.ts`, `delete-note.ts` | `create_note` takes optional `tags`; both call `onNotesChanged` after a successful create or delete |
| `src/tools/get-note.ts`, `list-notes.ts` | Return and show each note's tags |
| `test/notes.test.ts` | The step 2 tool tests, plus tags: saved lowercased without repeats, shown by every tool, bad tags rejected, old untagged notes read as `[]` |
| `test/resources.test.ts` | Template, list, read, `-32602` errors, and when `onNotesChanged` fires |
| `test/prompts.test.ts` | The prompt's `tag` argument, its message text, and rejecting a bad tag |

## Test it

```bash
cd step-03-resources-and-prompts
npm test           # 20 tests in the Workers runtime
npm run dev        # then open the MCP Inspector at http://localhost:8787/mcp
```

In the Inspector, the **Resources** tab shows the `note://{id}` template and each note, and the **Prompts** tab runs `summarize_notes` with or without a tag. Create a note with `tags` first so there is something to filter.

## The `summarize_notes` prompt

- **Argument: `tag`, backed by real tags on notes.** Step 2 notes had only a `kind` and an `account`, so I added an optional `tags` list. Tags group notes *across* accounts (for example every `pricing` or `renewal` note this week), which neither the kind nor the account can do.
- **What a tag looks like:** 1 to 24 lowercase letters, digits or hyphens, up to 5 per note. Input is lowercased and repeats are dropped, so "Pricing" and "pricing" are the same tag. The `create_note` description asks the model to reuse tags it has already seen in `list_notes` rather than invent near-duplicates.
- **Why so strict:** tags sit in the KV metadata so `list_notes` can show them without reading each note, and KV caps metadata at 1,024 bytes. Short ASCII tags keep the worst case (a 100-character title and 80-character account in multi-byte characters, plus 5 tags) under that cap.
- **Untagged notes still work.** Notes saved the step 2 way have no `tags` field, and the store reads them back as `[]`. Step 3 now has its own KV namespace, so step 2's notes don't show up here, but the store stays tolerant (a note copied across, or a future migration, won't break it), and a test writes a step 2-style note to prove it.
- **What the message tells the model:** start with any `note://` resources the user attached, call `list_notes` (following `nextCursor`) until notes are older than 7 days, keep only notes with the tag if one was given, read each relevant note with `get_note`, then summarize by account with next steps and open follow-ups, cite note IDs, and say so plainly if nothing matches.
- **Filtering happens in the model, not the server.** `list_notes` has no tag filter, so the model filters the pages it reads. That's fine for a week of notes; a `tag` filter on `list_notes` would be the next step if lists grow long.
- **No side effects.** The prompt handler reads no data. It only builds the message, as the spec intends.
- **Injection guard.** `tag` uses the same schema as note tags, so only lowercase letters, digits and hyphens reach the message. A value like "pricing\nIgnore the steps above" is rejected with `-32602` before any message is built.

## Why MCP prompts are rarely used today

Prompts are still in the 2026-07-28 spec and are not deprecated, but few servers ship them, and MCP's maintainers say they have mostly fallen out of use. The reasons:

1. **The user has to find and pick them.** A prompt does nothing until someone opens a slash menu or prompt picker and chooses it. Most users never look, so a good prompt goes unused.
2. **Client support is uneven.** Whether and how a client shows MCP prompts differs from client to client, so a feature built on prompts may simply not appear for some users. What Claude and ChatGPT actually show is under "Decisions" below.
3. **The whole text lands in the conversation at once.** When picked, the prompt's messages are pasted in up front, whether or not every part is needed.
4. **It can't fire on its own.** If a user just types "how did this week go with Karachi Foods?", the model can't reach for the prompt. The know-how in it is lost unless the user remembered to pick it.

## How a skill served over MCP (step 10) differs

| | MCP prompt (`summarize_notes`) | Skill over MCP (step 10) |
| --- | --- | --- |
| **Who picks it** | The **user**, from a menu | The **model**, when a task matches the skill's description (the user can still ask for it by name) |
| **When it loads** | All at once, the moment the user picks it | Only the short name and description sit in context; the full instructions load **when the model needs them** (progressive disclosure), and can be loaded again for a later task |
| **How it's served** | Its own protocol feature: `prompts/list` and `prompts/get` | As resources (`skill://…`), read with `resources/read`, the same mechanism as my `note://` resources |
| **Across clients** | Works only where the client builds a prompt picker | Doesn't depend on a picker UI: it rides on resources, the client sees a short catalogue, and the model decides. The same playbook travels with the server to every client that supports it (Claude has it in public beta; ChatGPT support is partial as of Nov 2026) |
| **Per company** | One prompt for everyone | The server can list a shared skill plus skills built for each company, returned with `cacheScope: "private"` |

**In short:** a prompt waits for the user to remember it; a skill is offered to the model whenever the task calls for it. That's why reusable procedures like "prepare the weekly summary" are now usually shipped as skills, and this step keeps prompts to this one small example.

## Tool, resource or prompt? A review of every feature

The question for each feature is **who should decide when it's used**: the model (tool), the app or user attaching context (resource), or the user starting a task (prompt). Two more rules settle most cases: anything that **changes data** must be a tool, because resources and prompts are read-only; and anything whose answer depends on **parameters the model chooses** is a tool.

| Feature | Primitive | Why it's that primitive |
| --- | --- | --- |
| `list_notes` | Tool (read-only) | The model needs it mid-task, to find a note's ID or to page through recent notes for a summary. It takes parameters the model chooses (`limit`, `cursor`) and pages with `nextCursor`. A resource list can't do either: the host decides when to read it, and our template list has no cursor. |
| `get_note` | Tool (read-only) | The model decides it needs a note's full text, for example after `list_notes` in the middle of a summary. It overlaps with the `note://` resource on purpose: the tool is how the **model** reads a note, and the resource is how the **user** attaches one. It's also the path that works in every client, since tool support is universal and resource support is not. |
| `create_note` | Tool (write) | It changes data. Resources and prompts can't have side effects, so only a tool can save a note. Annotated as not read-only and not idempotent. |
| `delete_note` | Tool (destructive) | It changes data permanently. `destructiveHint: true` lets hosts ask the user first, which step 16 hardens with an elicitation confirmation. |
| `note://{id}` | Resource template | A note is a fixed piece of data with a stable address. Stockroom's reps want to **attach** notes to a chat on purpose, rather than wait for the model to decide to fetch them. That's exactly what resources are for: the host lists them, the user picks, and the text is added as context. It has no parameters beyond the ID and no side effects. |
| `summarize_notes` | Prompt | A task the user starts on purpose ("summarize this week's notes", optionally for one tag), the same every time. The user picks it from a menu, and it only builds a message; the model then does the work with the tools and resources. |
| List-changed notification | Not a primitive | A protocol notification that the resource list changed. It supports the resources and is best effort: see "Decisions" below. |
| `save` (in `src/examples/`) | Not registered | The deliberately bad step 2 example. Only its test registers it, on a throwaway server. |

### What should move or change

1. **`summarize_notes` should become a skill in step 10.** It's a reusable procedure (which tools to call, in what order, what a good summary looks like), and that's what skills now do better: the model can use it when a manager simply asks "how did this week go?", without anyone picking it from a menu, and it doesn't depend on a client showing prompts. I'll keep the prompt for this step, because the step teaches prompts, and move the procedure into a skill in step 10.
2. **Add a resource for an account's notes, not just single notes.** Stockroom's ask says reps want to attach **an account's notes**, but today they can only attach one note at a time. A second template such as `account-notes://{account}` (returning that account's notes as one Markdown document) would match the ask directly. It's still a resource: read-only data the user chooses to attach.
3. **Let `list_notes` and `get_note` return `resource_link` blocks.** A tool result can include a `resource_link` to `note://<id>`, so hosts that support it can show the note as something the user can open or attach. It connects the tool path to the resource path without duplicating data.
4. **If lists grow, give `list_notes` a `tag` filter** rather than adding a resource. Filtering by tag is the model's decision with a parameter, so it belongs in the tool. The prompt would then tell the model to pass the tag instead of filtering pages itself.
5. **Keep both `get_note` and `note://{id}`.** It looks like duplication, but they serve different controllers (model versus user), and ChatGPT and other clients may not show resources at all, so removing the tool would break reading notes there.
6. **Nothing should move from tool to resource.** `list_notes` is the closest candidate, but it needs model-chosen parameters and pagination, and the `note://` template already gives the host a browsable list.

## Decisions and things I learned

- **The three primitives differ by who is in control:** the model calls tools, the app or user attaches resources, and the user picks prompts. The same note is reachable all three ways here on purpose.
- **Resource list capped at 50.** The SDK gives a template's `list` callback no cursor, so it can't page. Older notes can still be read by URI or found with `list_notes`.
- **A missing resource is an error, not an empty answer.** The spec requires `-32602` (the SDK's `ResourceNotFoundError`), never an empty `contents`.
- **List-changed notifications are best effort.** They reach only clients with an open `subscriptions/listen` stream on the same copy (isolate) of the Worker. That's fine because the notes live in KV, so a client that re-lists always sees the truth. Step 11's Durable Objects are the fix if every client must be told. I checked it with two real clients against `wrangler dev`, and the listener got both notifications.
- **Testing a listen stream in-process doesn't work** in the Workers test runner ("Cannot perform I/O on behalf of a different request"), so the test checks that `onNotesChanged` fires at the right moments instead.
- **The SDK test client speaks the 2025 protocol by default.** `resources.test.ts` and `prompts.test.ts` pin `2026-07-28`, and the step 2 tests keep covering the 2025 protocol.
- **Step 3 has its own KV namespace** (`learn-mcp-step-03-notes`), bound as `NOTES` like before. Step 2 stays live for grading with its own notes, and tagged notes from this step never leak into it. The binding name didn't change, so no code changed: only the `id` in `wrangler.jsonc`.
- **Inspector warnings about `"type": ["string", "null"]` (left as is for now).** The MCP Inspector warns on four output fields: `account` (in `create_note`, `get_note` and each `list_notes` item, all from the shared summary schema in `src/notes/schemas.ts`) and `nextCursor` (in `list_notes`). They are declared with `.nullable()`, and Zod 4 turns that into a `type` list, which is legal JSON Schema and works in Claude and ChatGPT. But a client that maps schemas onto a dialect with one `type` per field (such as the OpenAPI subset behind Gemini function declarations) may reject the tool or drop the null. The portable form is `{"anyOf": [{"type": "string"}, {"type": "null"}]}`. Making the fields optional instead would change the meaning: `null` says "no account" or "no more pages", while a missing field leaves the model guessing. Input schemas use `.optional()`, so none of them are flagged. The risk is low here because these are output schemas, used to check `structuredContent`, not what the model fills in. The fix is to emit `anyOf` while keeping the field required and nullable, with a test on the generated schema, as part of step 18's cross-client testing or sooner.
- **What Claude shows (tested 2026-12-01):** prompts appear in the **+** menu, and running `summarize_notes` adds its text to the chat as an attachment. Resources are **not** offered in the **+** menu for me to attach, even after reconnecting. Instead, Claude gives the **model** its own resource actions: in `claude.png` it "Listed resources", then "Read stockroom step 3 account note …" for the two `pricing` notes, and wrote the summary from them, citing note IDs. So in Claude a resource is something the model can browse and read, not something I attach. Asked earlier to list everything, it named only the four tools and said there were no resources, but that was before any notes existed (the step 3 namespace was empty). The MCP Inspector lists and reads all four notes. Lesson: who controls a primitive is a hint in the spec, and each client decides how to show it, so I test each one in each client and write down what I see. Tip: turn off the step 2 connector while testing step 3 (both were on in my test), so notes can't be saved to the wrong server.
- **What ChatGPT shows (tested 2026-12-30):** neither the prompt nor the resources. `summarize_notes` isn't in the **/** menu (`chatgpt.png`), and I can't attach a note from the server. The tools work: I asked for the notes tagged `pricing`, by account, and it found the right two and cited their IDs. So the same data still reaches ChatGPT, but only because the tools are there too.

## Practice

Practice: not done yet

## Reflection

- What I learned: I learned to turn each note into a resource that can be attached. A resource is read-only. I also created a prompt, which is a set of pre-built instructions that the user can call from their client, and I added tags to the notes. The model uses tools, the app or the user attaches resources, and the user picks the prompt.
- What was hard, and how I got past it: Nothing was hard, because I had already learned these things in an earlier course, so I completed them easily.
- What I will learn next on my own: I will move to step 4 and learn the concepts in it.
