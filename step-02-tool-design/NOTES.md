https://learn-mcp-step-02.codewithhamza119.workers.dev/mcp

# Step 02 — Designing Good Tools: notes

Deployed 12 Dec 2026 to Cloudflare Workers (script `learn-mcp-step-02`,
compatibility_date 2026-12-12); KV binding attached 13 Dec 2026.
Verified live by curl: `/health` 200 with `{"storage":"kv"}`, MCP
`tools/list` returns the four notes tools, and a live `create_note`
call saved a note that the next request could list.

## What I built

A notes toolset for Stockroom sales reps — `list_notes`, `get_note`,
`create_note`, `delete_note` — on the stateless `createMcpHandler`
(MCP SDK v2) pattern, self-contained in this folder:

- Names use the user's words; descriptions say when to use each tool and
  when not to (e.g. "do not guess ids — call list_notes first").
- Tight Zod input schemas: required fields, length limits (title ≤120,
  body ≤4000), `kind` enum (`call`/`visit`/`follow_up`/`general`),
  per-field descriptions.
- Every tool returns `structuredContent` plus a short text summary.
- Annotations: `readOnlyHint` on the reads, `destructiveHint` on
  `delete_note`, `idempotentHint` where true.
- Recoverable errors: a missing note or bad input returns what failed
  and the next call to make, instead of throwing.
- `examples/bad-tool-design.ts` + `TOOL-DESIGN.md`: a deliberately bad
  tool (`do_thing`, loose schema, no description/annotations) compared
  row by row with the good design, plus five tool-selection prompts.

## Storage — the honest part

Notes live in Workers KV: `wrangler.jsonc` declares the `NOTES` binding
and `KvNoteStore` stores each note under `note:<id>`, so every copy of
the Worker reads the same data. **The KV namespace is created and bound
on the live deploy (13 Dec 2026)** and `/health` reports
`{"storage":"kv"}` — notes now persist across isolates and requests.
Before the binding was attached the deploy ran on an in-memory store
and a note created by one request was not listed by the next, because
a different isolate answered — exactly the statelessness lesson of
this step, and why the binding matters.
The KV code path is also covered by a test with a fake KV.

## Tests

`npm test` — 6 tests, all passing (builds the esbuild bundle first, then
`node --test` against the same artifact that is deployed): create/list/
get/delete round trip, query+kind filters and limits, recoverable
validation errors, missing-note errors, KV store keying across store
instances, `/health` storage reporting. `npm run typecheck` clean.

## Pending (not done, not claimed)

- Works-in-claude.ai/Claude Desktop and ChatGPT checks, and the
  `claude.png` / `chatgpt.png` screenshots showing the model choosing
  the right notes tool: **pending** — they need the account holder in a
  browser; no screenshots were faked.
- The five tool-selection prompts in `TOOL-DESIGN.md` still need their
  manual run in Claude and ChatGPT.
- Git commit/tag `step-02-done` and form submission: handled by the
  repo owner, not done here.

## Reflection

I learned that a tool's name, description and schema are the whole interface — the model never sees my code, so every vague word becomes a wrong call.
The hard part was storage: before the KV binding was attached my live note vanished between requests, and seeing that failure taught me the stateless lesson better than reading it; with KV bound (13 Dec) the notes now survive between isolates.
Next I will learn resources and prompts.
