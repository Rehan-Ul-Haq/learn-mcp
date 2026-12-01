# Bad vs good: the same tool designed twice

Both tools save an account note to Workers KV. The model never reads their code: it sees only what the server sends in `tools/list`. Whether a tool gets called correctly depends on that.

- **Bad:** `save`, in [src/examples/bad-create-note.ts](src/examples/bad-create-note.ts). Never registered or deployed.
- **Good:** `create_note`, in [src/tools/create-note.ts](src/tools/create-note.ts).

[test/bad-tool.test.ts](test/bad-tool.test.ts) runs both side by side and backs up each claim below.

## What the model sees

**Bad:**

```json
{
  "name": "save",
  "inputSchema": {
    "type": "object",
    "properties": { "text": { "type": "string" }, "type": { "type": "string" } },
    "required": ["text"]
  }
}
```

**Good** (trimmed; the server sends a description for every field):

```json
{
  "name": "create_note",
  "title": "Create an account note",
  "description": "Save a new account note for the sales team, such as a summary of a call, a meeting, an email or a follow-up to do later. Use this when the user asks to record, save, log or write down something about a customer or account. Each call creates one new note; it never changes an existing note. Returns the new note's ID, title, kind, account and creation time.",
  "inputSchema": {
    "properties": {
      "title":   { "type": "string", "minLength": 1, "maxLength": 100, "pattern": "^[^\\x00-\\x1f\\x7f]+$" },
      "body":    { "type": "string", "minLength": 1, "maxLength": 4000 },
      "kind":    { "type": "string", "enum": ["call", "meeting", "email", "follow_up", "general"], "default": "general" },
      "account": { "type": "string", "minLength": 1, "maxLength": 80 }
    },
    "required": ["title", "body"]
  },
  "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false }
}
```

## Why the good version gets called correctly more often

| | Bad `save` | Good `create_note` | What this does to the model's calls |
|---|---|---|---|
| **Name** | `save`: save what, where? | verb plus noun | Users connect many servers at once. A file server or an email server may also offer a "save" tool, and the model has to guess between them. `create_note` names the action and the thing. |
| **Description** | none | what it does, when to use it, what it returns, what it doesn't do | With no description, the model guesses from the name alone, so it may never pick the tool, or pick it for the wrong job. It also can't tell that the tool only creates and never edits. |
| **Choices** | `type` takes any string | `kind` is an enum of five values | The bad tool gets `"Call"`, `"phone call"` and `"lunch"` for the same idea, so notes can't be grouped or filtered later. An enum shows the model the valid options up front. |
| **Limits** | none: empty text and any length are accepted | required fields, length limits, one-line title | Bad input gets in without a word, so the model never learns it made a mistake. The good schema rejects it at once with a message, and the model can retry correctly. |
| **Return value** | `"ok"` | the new note's ID and summary, as text and as structured content | After `"ok"`, the model can't read or delete the note it just made. It may also call the tool again to be sure, which saves a duplicate. With the ID, `get_note` and `delete_note` work straight away. |
| **Annotations** | none | all four hints set | With no hints, Claude and ChatGPT must assume the tool may be destructive and reach outside systems, so they may ask for a confirmation every time. Accurate hints let the host prompt only when it should. |

## The lesson

Each gap in the bad tool forces the model to guess, and each guess is a chance for a wrong call. That is exactly what Stockroom can't afford in front of a customer's staff. The good tool turns those guesses into facts: when to use it, what to pass, what is allowed and what comes back. When the model still gets something wrong, the server catches it and says how to fix it.

**What has and hasn't been measured.** The tests prove what each tool accepts, rejects and returns. They don't measure how often a model picks each tool: that comes from trying real prompts in Claude and ChatGPT once the server is deployed.
