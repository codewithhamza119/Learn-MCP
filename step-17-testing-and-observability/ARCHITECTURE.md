# ARCHITECTURE.md — boundaries of this server (step 17)

One Worker, one source file (`src/index.ts`) organised in sections.
The boundaries below are the rules; `scripts/check-architecture.sh`
enforces every rule a search can check, and CI runs it on every push.
A rule and the code it governs are never changed in the same commit.

## Sections (in file order)

1. **Structured logging** — `redact()`, `logEvent()`, `logBuffer`.
2. **Metrics** — counters only.
3. **Auth** — key registry, `authenticate()`.
4. **Rate limiting**.
5. **Store** — `RecordStore`.
6. **Validation** — Zod schemas.
7. **Tools** — tool logic + `buildServer()`.
8. **Worker entry** — `fetch` wrapper.

## Rules

1. **Only the Auth section reads secrets from env** (`API_KEYS`).
   Tool code receives a verified `Principal`, never env.
2. **Only the Store section builds store keys**, and every key starts
   with the tenant from the verified principal (`tenant:id`).
3. **No tool input schema has a tenant, company, org or user field.**
   The tenant comes from the key, never from model input.
4. **Only the logging section writes log lines** (`console.log` appears
   nowhere else), and every line passes through `redact()` first.
5. **Every tool runs through `runTool()`** so timing, structured
   logging and metrics cannot be forgotten per tool.
6. **No cross-step imports.** This folder is self-contained; nothing
   imports from another `step-*` folder.
7. **No secrets in source.** Demo keys are the documented exception
   (public, grading only, disabled when `API_KEYS` is set); real keys
   live in Worker secrets / `.dev.vars`.

## What the check cannot catch

`scripts/check-architecture.sh` is text search. It cannot catch a rule
broken through indirection (a helper that reads env on a tool's behalf),
a tenant taken from a header instead of a schema field, or a log line
that leaks data through a field name `redact()` doesn't recognise.
Those stay code-review responsibilities; the tests (isolation suite,
log-content assertions) are the second line of defence.
