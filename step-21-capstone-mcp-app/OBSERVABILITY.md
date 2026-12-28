# Observability: where to look when something breaks

For whoever looks after Stockroom Inventory. Start with what you were told, find the log line, then open its trace.

## Start here

| What you hear | Look for | What it usually means |
| --- | --- | --- |
| "A tool failed" | `tool.call` with `outcome` = `error`, for that user or tool | `errorType` says whose problem it is ([below](#why-a-tool-call-failed)) |
| "Everything fails" | lines at **error** level, then `neon.connect_failed` | Neon or Hyperdrive is down, or a password changed. Check [Neon's status](https://neonstatus.com/) |
| "It keeps asking me to sign in" | `mcp.refused`, by `reason` | One `not_signed_in` is how every connection starts. `not_a_member`: they were removed. `insufficient_scope`: reconnect the app and approve the scope it names |
| "It's slow" | the trace of a slow `tool.call` | The longest span is the answer: `db.connect` (Neon waking up) or one `db.query` |
| "It uses the wrong tool" | nothing is logged as wrong | Run `npm run evals`, and compare with the last results in `evals/`. Many `invalid_input` for one tool also point to a confusing description |
| "It says I'm doing too much" | `tool.call` with `outcome` = `rate_limited` | More than 120 reads or 20 changes in a minute for one person |
| "Nobody was reminded" | `reminder.*`, by `orderNo` | See [reminders](#reminders) |
| "Who approved this?" | the audit log, not these logs | A manager asks the app, which uses `list_audit_log`. It is kept in Neon, and not deleted after a week |

## The three places

In the Cloudflare dashboard, open **Workers & Pages** and choose `learn-mcp-step-21` (production) or `learn-mcp-step-21-staging`.

1. **Logs** (under **Observability**) say what happened. Filter on any field, such as `event` or `tool`.
2. **Traces** (the same page) say where the time went, and which part failed.
3. **Metrics** say whether it is getting worse: requests, errors and CPU time.

Logs and traces are kept for 7 days, and new ones take up to a minute to appear.

## The log line for a tool call

Every call leaves exactly one, even if the tool doesn't exist or its arguments are wrong:

```json
{ "event": "tool.call", "tool": "list_stock", "userId": "VDJY…", "orgId": "gx1t…", "clientId": "https://claude.ai/…", "outcome": "error", "durationMs": 212, "errorType": "database" }
```

`outcome` is `ok`, `error`, `refused` (by role or rule), `confirmation_needed`, `input_required` (a form was shown) or `rate_limited`.

### Why a tool call failed

| `errorType` | Level | Whose problem | What to do |
| --- | --- | --- | --- |
| `invalid_input` | info | The model's arguments don't fit | One is normal. Many for one tool: improve its description, then run the evals |
| `unknown_tool` | info | The app has an old list of tools | Reconnect the app |
| `tool_error` | info | The tool said no, and told the model why | Usually nothing |
| `database` | **error** | Ours: Neon or Hyperdrive | The `neon.*` line beside it has the Postgres code |
| `invalid_output`, or a name such as `TypeError` | **error** | Ours: a bug | Repeat it in a test, then fix it |

## Reminders

Each order has one Workflow run. A run has traces of its own, so follow it by its `requestId`, which every line about that run repeats, or by `orderNo`.

| Line | Level | Meaning |
| --- | --- | --- |
| `reminder.started` | info | The order has a run |
| `reminder.start_failed` | **error** | It has none, and the person was told. The order's next change tries again |
| `reminder.done` | info | A reminder was due. `result`: `sent`, `partly`, `failed`, `nobody`, `over_limit` or `email_off` |
| `reminder.email_refused` | **error** | The email service refused one for good. `code` says why |
| `reminder.look_failed` | **error** | The database was away for minutes. The run looks again in 6 hours |
| `reminder.not_recorded` | **error** | The reminder went out but couldn't be written down |

To see a run itself: dashboard, **Workflows**, the Worker's `-order-reminders`. The run's name is `order_<company ID>_<order number>`.

## Every other line

| Line | Level | Meaning |
| --- | --- | --- |
| `mcp.refused` | warning | A request was stopped before any tool ran. `reason` says why |
| `confirm.answered` | info | Somebody answered a confirmation form: accept, decline or cancel |
| `audit.write_failed` | **error** | A call worked, but its audit row is missing |
| `neon.connect_failed`, `neon.query_failed` | **error** | The database refused or didn't answer |
| `neon.connection_error` | warning | An open connection broke |
| `skills.rules_unavailable` | warning | The skills were listed without the company's own rules |

## The spans in a trace

| Span | What it covers | Useful fields |
| --- | --- | --- |
| `tool.call` | the whole call | `gen_ai.tool.name`, `user.id`, `stockroom.outcome`, `error.type` |
| `db.transaction` | one company's transaction | `stockroom.org_id`, `stockroom.access` |
| `db.connect`, `db.query` | connecting, and each statement | `db.operation.name` |
| `workflow.create`, `workflow.send_event` | starting an order's run, and waking it | `stockroom.org_id` |
| `email.send` | one reminder email | `stockroom.reminder`, `error.code` |

Cloudflare adds its own spans for D1 and `fetch`. A span of 0 ms can still have taken time: a Worker's clock moves only when it waits for something outside.

## From the terminal

Paste this once, inside this folder:

```bash
WORKER=learn-mcp-step-21-staging   # or learn-mcp-step-21

# logs <hours back> '<filters, as JSON>'
logs() {
  local now=$(($(date +%s) * 1000))
  npx cf o11y telemetry query --query-id adhoc --view events --limit 50 \
    --timeframe-from $((now - $1 * 3600000)) --timeframe-to $now \
    --parameters-filters "[{\"key\":\"\$metadata.service\",\"operation\":\"eq\",\"type\":\"string\",\"value\":\"$WORKER\"},$2]"
}

# Our own failures in the last 24 hours
logs 24 '{"key":"$metadata.level","operation":"eq","type":"string","value":"error"}'

# Every tool call in the last hour
logs 1 '{"key":"event","operation":"eq","type":"string","value":"tool.call"}'

# Everything about one order's reminders
logs 24 '{"key":"orderNo","operation":"eq","type":"string","value":"PO-261227-7KQ2M"}'

# One whole trace, with the $metadata.traceId of any line above
logs 24 '{"key":"$metadata.traceId","operation":"eq","type":"string","value":"PASTE-THE-TRACE-ID"}'
```

## What is never recorded

Logs and traces are read by more people than the database is. They hold IDs, order numbers, names of our own things, counts and codes.

- **Never:** tokens, secrets, passwords, a tool's arguments, people's or suppliers' names, email addresses, SQL text, or an error's own message.
- **Off on purpose:** Cloudflare's own line for each request, because it holds the visitor's IP address.
- **Removed before storage:** the part of an address after `?`, because invitation and sign-in links carry codes there.
- **Still there:** Cloudflare adds the caller's city and browser to its traces.

`test/observability.test.ts` and `test/secrets.test.ts` check the first group.

## Limits

- Everything is recorded now. Logs and traces share the free plan's 0.5 GB a day, and then nothing more is recorded until 00:00 UTC. On a busy server, lower the traces' rate first.
- **Nothing sends an alert yet.** Somebody has to look.
