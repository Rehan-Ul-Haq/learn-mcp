# Observability: where to look when something breaks

For whoever is looking after `learn-mcp-step-20` (production). Step 20 has no staging server. Start with the symptom, then use the log line to find the trace.

## Start here

| What you hear | Look for | What it usually means |
| --- | --- | --- |
| "A tool failed" | `tool.call` lines with `outcome` = `error`, for that user or tool | `errorType` says whose problem it is: see [the table below](#why-a-tool-call-failed) |
| "Everything is failing" | lines at **error** level, then `neon.connect_failed` | Neon or Hyperdrive is down, or a password changed. Check [Neon's status](https://neonstatus.com/) and that the branch exists |
| "I can't connect" or "it keeps asking me to sign in" | `mcp.refused` lines, by `reason` | `not_signed_in` once is how every connection starts; over and over means sign-in isn't finishing. `not_a_member`: they were removed from the company. `insufficient_scope`: reconnect the app and approve the scope it names |
| "It's slow" | the trace of a slow `tool.call` | The longest span is the answer: `db.connect` (Neon waking up), one `db.query` (a slow statement), `ai.embed` (Workers AI) |
| "The assistant uses the wrong tool" | not an error, so nothing is logged as one | Run `npm run evals` and compare with the last results in `evals/`. Many `invalid_input` for one tool also point to a confusing description |
| "It says our plan has run out" | `tool.call` with `outcome` = `plan_limit`, by `orgId` | The company used its month. `get_my_plan` shows the counts; an admin upgrades at `/plans` |
| "I paid, but we're still on Free" | `stripe.handled`, `stripe.refused` and `stripe.failed` lines | No line: Stripe never called, so check the webhook's address and events in Stripe. `stripe.refused` with `bad_signature`: `STRIPE_WEBHOOK_SECRET` is wrong. `stripe.failed`: Stripe will send it again; resend it from its Dashboard once fixed. `not_ours`: the checkout wasn't started here |
| "It says I'm doing too much" | `tool.call` with `outcome` = `rate_limited` | 120 reads, 20 searches or 20 changes a minute per user |
| "My import is stuck" | `import.*` lines with its `importId` | `import.retry`: the database wasn't answering, it will try again. `import.dead_lettered`: it gave up, and `get_import_status` shows the rows |
| "My report never finished" | `report.*` lines with its `reportId` | `report.failed`, `report.refused` or `report.expired` says why. No line after `report.queued`: look at the Workflow run, whose ID is the report's ID |
| "The webhook never came" | `events.*` lines with its `eventId` | `events.webhook_failed`: the receiver answered badly, more tries follow. `events.gave_up`: five tries failed. `events.queue_failed`: the hourly relay sends it again |
| "Who removed this person?" | the audit log, not these logs | An admin asks the assistant: `list_audit_log`. It is kept in Neon and doesn't expire after a week |

## The three places

1. **Logs** say *what happened*. Cloudflare dashboard: **Workers & Pages**, `learn-mcp-step-20`, **Observability**. Filter on any field, such as `event` or `tool`.
2. **Traces** say *where the time went* and *which part failed*. The same page, **Traces**. A log line written during a call is attached to its span, so you can go from one to the other.
3. **Metrics** say *whether it's getting worse*: requests, errors and CPU time. The same Worker, **Metrics**.

Logs and traces are kept for **7 days**. New ones take up to a minute to appear.

## The log line for a tool call

Every `tools/call` leaves exactly one, even when the tool doesn't exist or its arguments are wrong:

```json
{
  "event": "tool.call",
  "tool": "list_orders",
  "userId": "VDJY…",
  "orgId": "gx1t…",
  "clientId": "https://claude.ai/…",
  "outcome": "error",
  "durationMs": 212,
  "errorType": "database"
}
```

- `outcome`: `ok`, `error`, `refused` (by role or rule), `confirmation_needed`, `input_required` (a form or a link was shown), `rate_limited` or `plan_limit` (the company's month is used up).
- `method.call` is the same line for the Tasks and Events methods, with `method` instead of `tool`.
- Every other line is one JSON object too, with an `event` name such as `import.batch_done`.

### Why a tool call failed

| `errorType` | Level | Whose problem | Next step |
| --- | --- | --- | --- |
| `invalid_input` | info | The model sent arguments that don't fit | One is normal. Many for one tool: improve its description or schema, then run the evals |
| `unknown_tool` | info | The app has an old tool list | Reconnect the app |
| `tool_error` | info | The tool said no and told the model why, such as an unknown customer | Usually nothing |
| `database` | **error** | Ours: Neon or Hyperdrive | The `neon.*` line beside it has the Postgres code |
| `workers_ai` | **error** | Ours: search by meaning is down | `search.workers_ai_failed` has the code. 4006 is the daily free allowance used up |
| `queue`, `workflow` | **error** | Ours: the work couldn't be handed over | `import.send_failed`, `report.start_failed` or `report.approve_failed` |
| `invalid_output`, or an error's class name such as `TypeError` | **error** | Ours: a bug | Reproduce it with a test, then fix it |

## The spans in a trace

| Span | What it covers | Useful attributes |
| --- | --- | --- |
| `tool.call`, `method.call` | the whole call | `gen_ai.tool.name`, `user.id`, `stockroom.outcome`, `error.type` |
| `db.transaction` | one company's transaction | `stockroom.database` (which database), `stockroom.access` |
| `db.connect`, `db.query` | connecting, and each statement | `db.operation.name` (`SELECT`, `COMMIT`), `db.response.returned_rows` |
| `ai.embed` | turning text into numbers for search | `stockroom.texts` |
| `queue.send`, `queue.process` | handing a message over, and handling it | `messaging.destination.name`, `stockroom.request_id`, `stockroom.attempt` |
| `workflow.create`, `workflow.send_event`, `workflow.status`, `workflow.terminate` | each call to a report's run | `stockroom.report_id` |

Cloudflare adds its own spans for D1, KV, Durable Objects and `fetch`. Two things to know:

- **Background work is a separate trace.** A queue message or a Workflow run starts its own. Follow it by `requestId`: the tool that started the work logs it (`import.queued`, `report.queued`, `events.queued`), and every later line and `queue.process` span repeats it.
- **A span of 0 ms isn't always instant.** Workers' clock only moves when the code waits for something outside, so pure calculation shows as 0.

## Asking from the terminal

The agent runs these. Paste the helper once per terminal, from this folder (it is signed in to the right Cloudflare account):

```bash
WORKER=learn-mcp-step-20   # production

# logs <hours back> '<more filters, as JSON>'
logs() {
  local now=$(($(date +%s) * 1000))
  npx cf o11y telemetry query --query-id adhoc --view events --limit 50 \
    --timeframe-from $((now - $1 * 3600000)) --timeframe-to $now \
    --parameters-filters "[{\"key\":\"\$metadata.service\",\"operation\":\"eq\",\"type\":\"string\",\"value\":\"$WORKER\"},$2]"
}

# Our own failures in the last 24 hours
logs 24 '{"key":"$metadata.level","operation":"eq","type":"string","value":"error"}'

# Every call to one tool in the last hour
logs 1 '{"key":"tool","operation":"eq","type":"string","value":"list_orders"}'

# Tool calls slower than 3 seconds
logs 24 '{"key":"event","operation":"eq","type":"string","value":"tool.call"},{"key":"durationMs","operation":"gt","type":"number","value":3000}'

# Everything about one piece of background work
logs 24 '{"key":"requestId","operation":"eq","type":"string","value":"PASTE-THE-REQUEST-ID"}'

# Live, while you reproduce the problem
npx cf observability tail --worker "$WORKER"
```

One whole trace: take `$metadata.traceId` from any line above, and it returns every span and log line in that request.

```bash
logs 24 '{"key":"$metadata.traceId","operation":"eq","type":"string","value":"PASTE-THE-TRACE-ID"}'
```

And the metrics, with a second helper:

```bash
# metrics <hours back> '<filters>' '<calculations>' '<group by>'
metrics() {
  local now=$(($(date +%s) * 1000))
  npx cf o11y telemetry query --query-id adhoc --view calculations --chart-type aggregate --ignore-series --limit 50 \
    --timeframe-from $((now - $1 * 3600000)) --timeframe-to $now \
    --parameters-filters "[{\"key\":\"\$metadata.service\",\"operation\":\"eq\",\"type\":\"string\",\"value\":\"$WORKER\"},$2]" \
    --parameters-calculations "$3" --parameters-group-bys "$4"
}

# Calls and response times for each tool, by outcome
metrics 24 '{"key":"event","operation":"eq","type":"string","value":"tool.call"}' \
  '[{"operator":"count","alias":"calls"},{"operator":"median","key":"durationMs","keyType":"number","alias":"p50"},{"operator":"p95","key":"durationMs","keyType":"number","alias":"p95"}]' \
  '[{"type":"string","value":"tool"},{"type":"string","value":"outcome"}]'

# Requests and CPU time, by HTTP status
metrics 24 '{"key":"faas.trigger","operation":"eq","type":"string","value":"http"}' \
  '[{"operator":"count","alias":"requests"},{"operator":"p95","key":"cpu_time_ms","keyType":"number","alias":"cpu_p95"}]' \
  '[{"type":"number","value":"http.response.status_code"}]'
```

## What is never recorded

Logs and traces are read by more people than the database is, so they hold IDs, names of our own things, counts and codes only.

- **Never:** tokens, secrets, passwords, a tool's arguments, customer names, emails, SQL text sent to Neon, or an error's message (Postgres can quote a customer's email in one).
- **Off on purpose:** Cloudflare's own line per request (`invocationLogs`), because it holds the visitor's IP address and location. The trace has the path, status and timing instead.
- **Removed before storage:** query strings (`redactQueryString`), because invite and sign-in links carry IDs and codes there.
- **Still visible in traces:** Cloudflare records the caller's city and browser on each request, and the full path of a webhook address we call. Some services put a secret in that path, so treat access to this Cloudflare account as access to those webhooks.

`test/observability.test.ts` and `test/secrets.test.ts` check the first group. To find out who a `userId` is, an admin of that company uses `list_company_members` or `list_audit_log`; don't add names to the logs.

## Limits

- Everything is recorded now (`headSamplingRate: 1`). Logs and traces share the free plan's **0.5 GB a day**; when it is used up, Cloudflare records nothing more until 00:00 UTC. On a busy server, lower the traces' rate first and keep every log line.
- Nothing sends an alert yet. Somebody has to look.
