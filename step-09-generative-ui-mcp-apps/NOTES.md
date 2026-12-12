https://learn-mcp-step-09.codewithhamza119.workers.dev/mcp

# Step 09 — Generative UI with MCP Apps: Notes

Live MCP URL (above): `https://learn-mcp-step-09.codewithhamza119.workers.dev/mcp`
Health check: `https://learn-mcp-step-09.codewithhamza119.workers.dev/health` → `{"ok":true,"service":"learn-mcp-step-09","version":"1.0.0"}`

## What I built

Fixed MCP Apps screens the model selects from the request — the step-09 point in the fixed / approved-parts / open spectrum (step 19 composes from parts; open model-written HTML is out of scope because it is hard to keep safe):

- **Orders table** — `list_orders` (optional status filter) → `ui://stockroom/orders-table.html`. Status filter inside the widget re-calls `list_orders` through the host.
- **Sales chart** — `get_sales_summary` (by month or category) → `ui://stockroom/sales-chart.html`. Revenue is aggregated **on the server**, so the widget receives chart-sized data, never every raw order.
- **Order-entry form** — `show_order_form` (optional SKU prefill) → `ui://stockroom/order-form.html`. Submitting calls `create_order` back through the host (`app.callServerTool`), so the call runs as the signed-in user and every check (SKU exists, quantity bounds) is re-done on the server. The widget holds no token and never calls `/mcp` directly; hiding a tool from the model is never the protection.
- Each app tool links to its screen via `_meta.ui.resourceUri` and returns **text + `structuredContent`**, so a client that renders no widgets still gets the full answer — a text answer behind every screen.
- Widgets are self-contained HTML bundles (`src/widgets/*.entry.ts`, built by `scripts/build-widgets.mjs` with esbuild, no external resources, no CDN), using only the standard `@modelcontextprotocol/ext-apps` APIs — nothing Claude- or ChatGPT-specific, so one build serves both. They complete the `ui/initialize` handshake (`app.connect()`), self-fetch through the bridge if no tool result arrives, respect dark mode, label status with text (never colour alone), are keyboard-focusable, and escape all untrusted text before it reaches `innerHTML`.
- Tool descriptions tell the model which screen fits which question ("show me orders" → table; "how are sales doing" → chart; "place an order" → form). Try: *"Show me pending orders"*, *"Show me a sales chart by category"*, *"Open the order form for SKU-MOB-002"*.

**Honest scope:** widgets are vanilla TypeScript DOM following my capstone's widget pattern, not React — the behaviour, bundling and portability are the same, but I am not claiming React. Data is a seeded in-memory demo dataset for one fictional company; this standalone build has no sign-in (step 04) and no Neon (steps 05/06), so **no tenant-isolation claim is made** — with auth, every widget-called tool must re-check the caller's company, which is exactly where `create_order`'s server-side checks already sit.

## How to run, test, deploy

```bash
npm install
npm run build:widgets  # bundle src/widgets/*.entry.ts -> src/widgets/dist/*.html
npm run dev            # wrangler dev
npm test               # vitest: 6 tests (html bundles stubbed in tests)
npm run typecheck
npm run build          # widgets + esbuild bundle (--loader:.html=text) -> dist/worker.js
npm run deploy         # Worker: learn-mcp-step-09
```

## Verification (12 Dec 2026)

- Tests: **6/6 passed** — `_meta.ui.resourceUri` on all three app tools, `ui://` resources listed and readable as `text/html;profile=mcp-app`, orders filter, month/category aggregation sums, form data + `create_order` callback path with unknown-SKU rejection. Typecheck clean.
- Deployed as `learn-mcp-step-09`; `/health` verified live.
- Live `/mcp` JSON-RPC verified: `tools/list` → 4 tools; `list_orders {status:"pending"}` → 2 orders, $30,750; `get_sales_summary` → $238,510 across 14 orders by month; `resources/list` → the three `ui://` widgets; `resources/read ui://stockroom/orders-table.html` → full self-contained HTML (682,885 chars).

## Submission checklist status

- [x] All code in `step-09-generative-ui-mcp-apps/` (push/tag at submission time)
- [x] No secrets committed (`.dev.vars.example` only)
- [x] Deployed, `/mcp` URL works (verified above)
- [ ] Tenant isolation — **not claimed** (no auth in this standalone build; see honest scope above)
- [ ] Claude / ChatGPT rendering check — **pending:** rendering, theming, widget tool callbacks (status filter, form submit) and error states in both clients
- [ ] Screenshots `claude.png` / `chatgpt.png` — **pending, not yet taken.** None are committed yet; stated plainly rather than faked.
- [x] NOTES.md starts with the live `/mcp` URL; reflection at the end

## Reflection

I learned a tool gets its screen through metadata: the `ui://` resource is just HTML at an address, and `_meta.ui.resourceUri` on the tool is what tells the host to render it.
The hard part was the widget data path — the tool-result notification params are the result itself, and without the `ui/initialize` handshake some hosts open an empty card, so the widgets connect first and self-fetch as a fallback.
Next I will learn how composing a screen from approved parts (step 19) differs from picking one fixed screen, and how auth scopes every widget callback to one company.
