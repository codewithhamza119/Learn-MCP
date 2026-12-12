# OBSERVABILITY.md — where to look when something breaks (step 17)

## What the server emits

Every tool call emits **one structured JSON log line**:

```json
{"ts":"2026-12-12T02:30:00.000Z","event":"tool_call","traceId":"…","tenant":"org_acme","user":"ali","tool":"list_records","result":"ok","ms":3}
```

Other events: `mcp_request` (tenant, user, status, ms), `auth_refused`
(status, ms — never the presented key), `rate_limited` (tenant, limit).
Errors add `errorType` (the error class name, never a payload).

Rules that always hold:

- No API keys, secrets, tokens or record bodies in any log line.
  `redact()` scrubs secret-shaped field names before emission, and the
  tests assert the emitted lines contain neither keys nor bodies.
- Every line carries a `traceId`. Send `x-trace-id: <anything>` on the
  request to choose it; the response echoes it in `x-trace-id`.

## Where to look

| Question | Where |
| --- | --- |
| Is it up? | `GET /health` → `{"ok":true,…}` |
| Which tools are called / failing / slow? | `GET /metrics` (per-tool calls, errors, avgMs) |
| What happened on one call? | Workers Logs (`npx wrangler tail`, or dashboard → Workers → learn-mcp-step-17 → Logs), filter by `traceId` |
| Auth problems? | Log lines with `event:"auth_refused"`; `/metrics` → `authRefused` |
| A tenant hitting limits? | `event:"rate_limited"`; `/metrics` → `rateLimited` |
| Model picking the wrong tool? | `evals/` — automated choice-only run or the manual pass |

`wrangler.jsonc` enables Workers observability (`"observability":
{"enabled": true}`) so logs/traces are collected in the dashboard.

## Honest limits

- `/metrics` counters and the log ring buffer are **per-isolate memory**:
  they reset on restart and undercount across isolates. They are for
  spotting shape ("errors spiking on create_record"), not billing-grade
  numbers. Durable metrics would go to Workers Analytics Engine or a
  Durable Object.
- There are no custom spans around a database/queue/workflow because
  this step's server has none (in-memory store). The traceId is the
  correlation mechanism that exists; when Neon/queues arrive, the same
  traceId is what gets stamped on those calls.
- Dashboard screenshots of logs/traces are **pending** (need the account
  holder's browser) — see NOTES.md. Nothing here claims they were taken.
