Live MCP URL: https://learn-mcp-step-02.codewithhamza119.workers.dev/mcp

# Step 02 — Designing Good Tools: notes

Deployed 12 Dec 2026 to Cloudflare Workers (script `learn-mcp-step-02`,
deployment `d08c426c6dcb4be48f038c60ae39f6b8`, compatibility_date
2026-12-12). Verified live by curl: `/health` 200, MCP `tools/list`
returns the four notes tools, and a live `create_note` call saved a note.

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

Notes are designed for Workers KV: `wrangler.jsonc` declares the `NOTES`
binding and `KvNoteStore` stores each note under `note:<id>`, so every
copy of the Worker reads the same data. **The live deploy does not have
the KV namespace attached yet** (the namespace still needs creating and
its id pasting into `wrangler.jsonc`), so the deployed server runs on
the in-memory fallback and `/health` says so:
`{"storage":"memory-fallback"}`. This is visible live: a note created
by one request was not listed by the next request, because a different
isolate answered — exactly the statelessness lesson of this step.
To finish: `npx wrangler kv namespace create learn-mcp-step-02-notes`,
paste the id into `wrangler.jsonc`, redeploy with `npm run deploy`.
The KV code path itself is covered by a test with a fake KV.

## Tests

`npm test` — 6 tests, all passing (builds the esbuild bundle first, then
`node --test` against the same artifact that is deployed): create/list/
get/delete round trip, query+kind filters and limits, recoverable
validation errors, missing-note errors, KV store keying across store
instances, `/health` storage reporting. `npm run typecheck` clean.

## Pending (not done, not claimed)

- KV namespace creation + binding on the live deploy (above).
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
The hard part was storage: my live note vanished between requests because the KV binding was not attached, and seeing that failure taught me the stateless lesson better than reading it.
Next I will learn resources and prompts, and finish the KV binding so the notes survive between isolates.
