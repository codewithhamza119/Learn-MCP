# CLIENT.md — Stockroom Inventory: price, costs, handover

## What the client gets

Stockroom Inventory: an AI-native inventory & purchasing app that runs
inside Claude and ChatGPT. Staff ask in plain words; the right screen
appears in the chat. 31 tools, 4 interactive screens, multi-company
isolation, purchase orders, low-stock alerts, oversell diagnosis —
plus dashboard analytics, CSV import/export, a full audit trail of who
changed what, barcode lookup, reorder suggestions and advanced search.

## Running costs (per month, at hackathon scale)

| Item | Cost |
|---|---|
| Cloudflare Workers (free tier: 100k req/day) | $0 |
| Neon Postgres (free tier: 0.25 CU, 512 MB) | $0 |
| Domain / Workers.dev subdomain | $0 |
| **Total at demo/small-customer scale** | **$0/mo** |

At 10 companies × ~2,000 tool calls/day: still inside Workers free tier
for requests; Neon free tier holds ~10 small catalogs. First paid step
would be Neon Scale ($19/mo) if storage or branches grow — Cloudflare
Workers Paid ($5/mo) only if requests pass 10M/month.

## Price to charge

- **$49/month per company** — app + weekly reorder review included.
- **$29 per completed reorder review** — service-only, no app.
- Setup (import existing catalog from CSV): one-off **$99**.
- At $0 running cost, the first ~20 companies are ~pure margin minus
  support time. Revisit pricing when Neon/Workers paid tiers are needed.

## Handover / how to run it

1. Deploy: `npm run deploy` (needs `wrangler login` + secrets, see README).
2. Add a company: generate an API key, add it to `STOCKROOM_API_KEYS`
   (`{"<key>":"<orgId>"}`), share the key + the `/mcp` URL with that
   company's staff. Their data is isolated by `orgId`.
3. Connect: Claude → Settings → Connectors → custom connector with the
   `/mcp` URL; ChatGPT → custom MCP server. Staff sign in with the key.
4. Support: `npx wrangler tail` for live logs; `npm test` before any
   deploy; never commit `.dev.vars` or keys (fork is public).
5. Backups: Neon point-in-time recovery on paid tiers; on free tier,
   export the catalog (`stockroom://catalog` resource) weekly.

## Acceptance tests (run these in Claude after deploy)

Local status (10 Dec 2026): every item below is covered by the automated
suite (`npm test` 35/35, `npm run evals` 30/30) against the same seeded
data. The live run below is the client's own check after deploy — tick
each line when it passes in Claude/ChatGPT.

1. "Show me the inventory dashboard" → KPI cards + product table appear.
2. "What's low on stock?" → low-stock list, lowest first, with reorder qtys.
3. "Add 20 Sony headphones, purchase received" → stock goes 6 → 26.
4. "Remove 999 USB-C cables" → refused, stock unchanged at 60.
5. Create a PO with SoundWave Electronics, receive it → stock rises;
   receive it again → refused, stock unchanged.
6. A second company's key sees none of the first company's products.
7. "What is our most valuable stock?" → dashboard analytics: Laptops on top,
   Dell XPS 14 first by value ($6,495.00).
8. "Scan barcode 8901234567101" → MacBook Air M4 13-inch with live stock.
9. "What should we reorder this week?" → grouped by supplier with an
   estimated total ($17,601.00 on seed data); the Q30 headphones are NOT listed
   (already on open PO po_1001).
10. "Export the inventory as CSV" → header + 40 product rows.
11. Import a 2-row CSV (one new product, one price update) with a dry-run
    preview first, then confirm → new product created, price updated,
    bad rows reported.
12. "Show the stock history for green tea" → every change with reason
    and time, newest first.
13. Staff key: "add a product" → refused ("Only a manager can do this");
    "adjust stock" → works.
