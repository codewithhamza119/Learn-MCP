# ARCHITECTURE.md — Stockroom Inventory (boundaries)

The server is small on purpose. These boundaries are the control: when
most code is written with AI help, the shape is what gets governed.

## Boundaries

1. **Only `src/store.ts` imports the Neon driver** (`@neondatabase/serverless`).
   Tools never import it and never build SQL.
2. **Only `src/index.ts` resolves auth.** API key → `{ orgId, orgName, role }`.
   The org travels in `authInfo.extra`; no tool, resource or prompt ever
   takes a company or user ID as input.
3. **Only `src/server.ts` defines tools, resources and prompts.** It calls
   the `Store` interface — it does not know whether the store is memory or
   Neon.
4. **Widgets are static.** `src/widgets/*.entry.ts` are bundled by esbuild
   into single-file HTML served as `ui://` resources. They render only
   `structuredContent` from the server; every tool call they trigger is
   re-checked against the caller's company server-side.
5. **No request state in module scope.** `createMcpHandler` builds a fresh
   `McpServer` per request. The only module-level state is the local-dev
   `MemoryStore` (a stand-in for the database), the static widget HTML,
   and the per-company rate-limiter counters in `src/rate-limit.ts`
   (isolate memory — see NOTES.md for why that is not a global limit).
6. **Writes are explicit.** Mutating tools validate with Zod, enforce
   manager gates where required, and return recoverable errors (`isError`)
   instead of throwing. The CSV import additionally requires a dry-run
   preview + explicit confirm.
7. **Every mutation leaves an audit trail.** After a successful write the
   tool handler records one event (`store.recordAudit`, action +
   actor role + entity + summary) in the `audit_events` table. The audit
   write is awaited inside the handler — a fire-and-forget write after
   the response is dropped when the Worker isolate suspends (verified
   live 11 Dec 2026) — and a failed audit write never fails the mutation
   it describes.

## Check

`scripts/check-architecture.sh` fails any change that crosses a boundary.
Run it before every deploy (and in CI — see DEPLOY.md):

```bash
bash scripts/check-architecture.sh
```

## Data flow (one tool call)

```
Client (Claude/ChatGPT)
  → GET/POST /mcp  (fetch wrapper: resolveOrg from Authorization header, or `?api_key=` for clients that cannot send a header — ChatGPT)
  → per-company rate limit (429 when the minute budget is spent)
  → createMcpHandler factory → buildServer(org, store, widgets)
  → tool handler (Zod input → needManager? → store method, org-scoped)
  → { text, structuredContent } → model + widget (ui://)
```

## Failure the check caught (deliberate)

Adding `import { neon } from "@neondatabase/serverless"` to `src/server.ts`
to "quickly check a balance" makes `scripts/check-architecture.sh` fail:
only `src/store.ts` may import the driver. The fix is to add a method to
the `Store` interface instead — the boundary holds, and both stores keep
working.
