https://learn-mcp-step-01.codewithhamza119.workers.dev/mcp

# Step 01 — Hello World: Notes

Live MCP URL (above): `https://learn-mcp-step-01.codewithhamza119.workers.dev/mcp`
Health check: `https://learn-mcp-step-01.codewithhamza119.workers.dev/health` → `{"ok":true,"service":"learn-mcp-step-01","version":"1.0.0"}`

## What I built

The smallest useful remote MCP server for Stockroom, in TypeScript on Cloudflare Workers:

- **`greet`** — required `name` string, returns a friendly greeting as text + `structuredContent`.
- **`get_time`** — optional IANA `timezone` (defaults to UTC), returns formatted local time, ISO UTC and Unix seconds. An invalid timezone returns a recoverable error telling the model how to fix its input, so it can retry.
- Tool descriptions say plainly when to use each tool (and when not to), so the model picks correctly between them.
- **Stateless by design:** `createMcpHandler` is created once at module level and its factory builds a fresh `McpServer` per request. Nothing about a request lives in module scope, so any Worker copy can answer any request (MCP spec 2026-07-28, no sessions, no `initialize` handshake state).
- Zod input schemas and annotations (`readOnlyHint`, `idempotentHint`, `openWorldHint`) on both tools, following the capstone's conventions.

## How to run, test, deploy

```bash
npm install
npm run dev        # wrangler dev — local /mcp URL
npm test           # vitest: 7 tests, incl. 20 concurrent greet calls
npm run typecheck  # tsc --noEmit
npm run build      # esbuild bundle -> dist/worker.js
npm run deploy     # build + wrangler deploy (Worker: learn-mcp-step-01)
```

The 20-concurrent-calls test is the statelessness proof: 20 simultaneous `greet` calls with different names, each response checked to contain only its own name. That is exactly what breaks if one `McpServer` is shared at module level instead of built fresh inside the handler factory.

## Verification (12 Dec 2026)

- Tests: **7/7 passed** (health, 404, tool list, greet, get_time UTC + Asia/Karachi GMT+5, bad-timezone error, 20 concurrent greets). Typecheck clean.
- Deployed to my own Cloudflare account as `learn-mcp-step-01`; `/health` verified live.
- Live `/mcp` verified by JSON-RPC: `initialize` → server `learn-mcp-step-01 v1.0.0`; `tools/list` → `greet`, `get_time`; `greet {name:"Hamza"}` and `get_time {timezone:"Asia/Karachi"}` both returned correct results.

## Submission checklist status

- [x] All code in `step-01-hello-world/` (push/tag done by me at submission time)
- [x] No secrets committed (`.dev.vars.example` only; this step needs no secrets)
- [x] Deployed to my Cloudflare account, `/mcp` URL works (verified above)
- [ ] Works in claude.ai / Claude Desktop — **pending:** add the `/mcp` URL under Customize → Connectors and ask "Greet Hamza using the greet tool"
- [ ] Works in ChatGPT — **pending:** add as a custom MCP server and ask the same
- [ ] Screenshots `claude.png` / `chatgpt.png` — **pending, not yet taken.** No screenshots are committed yet; they will be added after the two client checks above. (Stated plainly rather than faked.)
- [x] NOTES.md starts with the live `/mcp` URL; reflection at the end

## Reflection

I learned that a remote MCP server is just a stateless web service: the handler is built once, but a fresh server must be built per request or concurrent users share state.
The hard part was trusting that no session exists — the 20-concurrent-greets test is what convinced me the factory-per-request pattern really isolates users.
Next I will learn how tool design (names, descriptions, schemas) decides whether the model picks the right tool, which is step 02.
