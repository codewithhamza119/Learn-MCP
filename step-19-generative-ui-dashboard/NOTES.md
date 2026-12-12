https://learn-mcp-step-19.codewithhamza119.workers.dev/mcp

# Step 19 — Intent-Driven Sales Dashboard: Notes

Live MCP URL (above): `https://learn-mcp-step-19.codewithhamza119.workers.dev/mcp`
Health check: `https://learn-mcp-step-19.codewithhamza119.workers.dev/health` → `{"ok":true,"service":"learn-mcp-step-19","version":"1.0.0"}`

## What I built

Generative UI as the bootcamp's north star: a manager asks in plain language and the model chooses and fills the right screen. No menus — intent over navigation — but also no model-written HTML. The model picks an **intent**; the server composes the dashboard from a small library of **approved sections** (KPI cards, bar chart, table, report), validated against a Zod discriminated-union schema before anything is returned. An intent outside the approved list is rejected, and the widget drops any section type it does not know instead of rendering it. Every dashboard also carries a full text summary, so clients without widgets still get the answer.

### Intent → composition map

| User asks | Intent | Screen composed |
| --- | --- | --- |
| "Give me the sales dashboard" | `overview` | KPIs + monthly chart + recent orders table |
| "How did we do last quarter?" | `last_quarter` | KPIs + monthly chart + report (best month, growth) |
| "Show me the sales forecast" | `forecast` | KPIs + history/forecast chart + how-to-read report |
| "Who are our top customers?" | `top_customers` | KPIs + customer table + customer chart |
| "Best-selling products?" | `top_products` | KPIs + product table + category chart |
| "Category mix?" | `category_mix` | KPIs + category chart (with share) + category table |
| "Orders needing attention?" | `pending_orders` | KPIs + open-orders table + next-actions report |

Tools: `sales_dashboard {intent}` (the composable app tool), `get_sales_forecast` and `top_customers` (app tools for the two most-asked intents), plus plain data tools `get_sales_summary` and `list_orders` for when the model needs numbers to reason with instead of a screen. All three app tools render `ui://stockroom/sales-dashboard.html`; intent buttons inside the widget re-call `sales_dashboard` through the host, so one widget recomposes itself for a different question. The `skill://monthly-sales-review` resource (step-10 pattern) names the intents to call for the monthly review. The forecast is a linear trend fitted to complete months and is labelled an estimate everywhere it appears — never presented as guaranteed revenue.

**Evaluation:** `eval/prompts.json` holds 20 realistic manager prompts with the expected tool and intent. The server side is tested (every expected intent composes a valid, distinct dashboard); running the prompts in Claude and ChatGPT to measure the model's tool choice is **pending** with the screenshots — not claimed before it happens.

**Honest scope:** seeded in-memory demo data for one fictional company. This standalone build has no sign-in (step 04), no Neon data, no Durable Object draft, queue import status or Workflow report runs — in production each section would be fed from the store that holds that piece, and every intent scoped to the caller's company from the verified token, never from widget input. No tenant-isolation claim is made here. Widgets are vanilla TypeScript DOM (capstone pattern), not React.

**Where generative UI helps vs fixed UI:** it shines for managers' varied questions, where no fixed dashboard matches every ask. For a clerk entering orders hundreds of times a day with the same fields, a fixed form (step 09) is faster and more predictable — composition adds variation exactly where repeat users want none.

## How to run, test, deploy

```bash
npm install
npm run build:widgets
npm run dev
npm test           # vitest: 9 tests incl. intent compositions + eval set
npm run typecheck
npm run build      # widgets + esbuild bundle (--loader:.html=text)
npm run deploy     # Worker: learn-mcp-step-19
```

## Verification (12 Dec 2026)

- Tests: **9/9 passed** — every intent composes a schema-valid dashboard from approved sections only, all 7 compositions are distinct, unknown intent rejected, forecast shape/labelling, rankings, skill resource, 20-prompt eval set mapping to real tools/intents. Typecheck clean.
- Deployed as `learn-mcp-step-19`; `/health` verified live.
- Live `/mcp` JSON-RPC verified: `tools/list` → 5 tools; `sales_dashboard {intent:"last_quarter"}` → Oct→Dec revenue $157,520, 9 orders; `{intent:"forecast"}` → composed forecast screen; `get_sales_forecast` → +$6,091/month trend, 2027-01 $59,825 (estimate); `resources/read ui://stockroom/sales-dashboard.html` → full HTML (684,217 chars); skill resource readable.

## Submission checklist status

- [x] All code in `step-19-generative-ui-dashboard/` (push/tag at submission time)
- [x] No secrets committed (`.dev.vars.example` only)
- [x] Deployed, `/mcp` URL works (verified above)
- [ ] Tenant isolation — **not claimed** (no auth in this standalone build; see honest scope)
- [ ] Claude / ChatGPT eval of the 20 prompts — **pending** (server side tested; model tool-choice not yet measured)
- [ ] Screenshots `claude.png` / `chatgpt.png` (two intents → two different dashboards) — **pending, not yet taken.** None are committed yet; stated plainly rather than faked.
- [x] NOTES.md starts with the live `/mcp` URL; reflection at the end

## Reflection

I learned generative UI does not mean the model writes the screen — it means the model chooses the intent and the server composes from approved, schema-checked parts.
The hard part was governance: making sure an unapproved intent or section type can never reach the widget, while still keeping a full text answer behind every composed screen.
Next I will learn how billing and distribution (step 20) put a price on this dashboard, and how the capstone combines all of it into one product.
