# CLIENT.md — Stockroom Inventory: price, costs, handover

## Discovery notes

Stockroom sells AI-native back-office software to small distributors
and retailers (5–50 staff). From the brief and from how these shops
work today:

- Stock lives in spreadsheets and memory; the owner finds out an item
  is finished when a customer asks for it.
- Reordering is a weekly, manual job: walk the shelves, write a list,
  message suppliers on WhatsApp, hope nothing was already ordered.
- Staff already live in chat apps, so a new back-office system they
  must log into separately will not be opened daily.
- The owner needs control: who changed stock, what was ordered, what
  it cost — and one company's data must never reach another company.

## Proposal

**In scope:** inventory + purchasing inside Claude and ChatGPT —
dashboard, low-stock alerts, reorder suggestions grouped by supplier
with estimated cost, purchase orders with draft approval, barcode
lookup, CSV import/export, audit trail, staff/manager roles,
multi-company isolation.

**Out of scope (this build):** point-of-sale billing, accounting/VAT,
supplier payments, customer-facing storefront, semantic (pgvector)
search, self-serve signup/billing. Each is a priced follow-up, not a
silent omission.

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

Why this price: the weekly reorder review replaces a recurring manual
job the owner already pays staff time for, and its result (a proposed
PO per supplier) is checkable before money moves — so the price is per
result, not per seat. $49/month bundles the app with that review for
shops that want both; $29/review serves shops that only want the
result. First step with any client is one paid pilot month, then the
numbers decide.

## Handover / how to run it

1. Deploy: `npm run deploy -- --env production` (needs `wrangler login`
   + secrets, see APP-README.md and DEPLOY.md).
2. Add a company: generate an API key, add it to `STOCKROOM_API_KEYS`
   (`{"<key>":"<orgId>"}`), share the key + the `/mcp` URL with that
   company's staff. Their data is isolated by `orgId`.
3. Connect: Claude → Settings → Connectors → custom connector with the
   `/mcp` URL + Bearer API key; ChatGPT → custom MCP server (its form
   cannot send a header, so use a dedicated key in the URL,
   `?api_key=<key>` — never the manager key, and revoke it when done).
4. Support: `npx wrangler tail` for live logs; `npm test` before any
   deploy; never commit `.dev.vars` or keys (fork is public).
5. Backups: Neon point-in-time recovery on paid tiers; on free tier,
   export the catalog weekly (`export_inventory_csv` tool /
   `stockroom://inventory.csv` resource) and keep the CSV off-server.
   Rotate a key by replacing `STOCKROOM_API_KEYS` — old keys stop
   working immediately.

## Demo feedback

Demo feedback is pending — no client demo feedback has been recorded
yet, so none is quoted here. This section will be filled with the
client's own words after the demo, before submission.

## Acceptance tests (run these in Claude after deploy)

Status (11 Dec 2026): every item below is covered by the automated
suite (`npm test` 89/89, `npm run evals` 30/30) and by 42/42 live
checks against the production server. The items below are the client's
own check after handover — tick each line when it passes live.

1. "Show me the inventory dashboard" → KPI cards + product table appear.
2. "What's low on stock?" → low-stock list, lowest first, with reorder qtys.
3. "Add 20 Sony WH-1000XM5 headphones, purchase received" → stock 6 → 26,
   and the change appears in the audit log with its reason.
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
12. "Show the stock history for SKU-AUD-023" → every change with reason
    code, reference and time, newest first.
13. Staff key: "add a product" → refused ("Only a manager can do this");
    "adjust stock" → works.
