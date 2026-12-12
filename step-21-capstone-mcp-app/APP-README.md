# Stockroom Inventory — MCP App

**Inventory & purchasing for electronics retailers, mobile shops and
distributors — run from inside Claude or ChatGPT.** Staff ask in plain
language ("what's low on stock?", "order 10 more Sony XM5s") and the
right screen appears in the chat: dashboard, low-stock alerts,
purchase-order card. No separate back-office to open, no spreadsheets.

Built as Stockroom's client-ready product (Panaversity FDE Hackathon,
learn-mcp step 21 capstone) — with the controls a real distributor
expects: an audit trail of who changed what, manager/staff roles,
draft → approve → receive purchase orders, reorder costing, supplier
performance, inventory reports and per-company rate limits.

## Who uses this

- **Mobile & laptop shops** — one counter, one shelf: barcode scan at the
  sale, low-stock alerts before the shelf empties, reorder grouped by
  supplier.
- **Electronics retailers** — multi-location stock (warehouse, display
  shelves, secure cabinet), oversold detection when reservations exceed
  stock, a daily briefing every morning.
- **Distributors** — purchase orders with draft approval, supplier
  performance (who delivers, who costs what), inventory valuation and
  period reports for the monthly review.
- **Small warehouses** — CSV import/export for the existing catalog,
  stock moves between locations, an audit log for every change.

- **Remote MCP server** on Cloudflare Workers (stateless, `createMcpHandler`)
- **MCP Apps UI** (`@modelcontextprotocol/ext-apps`): dashboard, adjust-stock
  form, low-stock alerts, purchase-order card — one server works in Claude
  *and* ChatGPT; text-only clients still get full text answers
- **Business data** in Neon Postgres (serverless HTTP driver), 3NF schema,
  `org_id` on every row; in-memory store for local dev/tests
- **Multi-tenant**: every query scoped to the company from auth — never from
  tool input. Cross-tenant suite in `test/tenant.test.ts`
- **31 tools** with Zod schemas + annotations, 5 resources, 2 prompts,
  1 skill playbook, 89 tests, 30-prompt eval set
- **Live (production):** `https://learn-mcp-step-21.codewithhamza119.workers.dev/mcp`
  — Neon-backed, API key required, tech catalog: 40 products / 441
  units / $89,446.00. Staging:
  `https://learn-mcp-step-21-staging.codewithhamza119.workers.dev/mcp`

## Prerequisites

- **Node.js 24 or later** (`node --version`) and npm. That's all — no
  accounts are needed to run locally.

## Quick start (local, no accounts needed)

Run these commands **in this folder** (`step-21-capstone-mcp-app/`), in
order. The widget bundle is build output (gitignored), so `npm run build`
must run before `npm run dev` on a fresh clone.

```bash
npm install
npm run build     # bundles widgets + typechecks (required on a fresh clone)
npm test          # 89 tests: store, tools over real MCP, tenant isolation, extras, evals, Neon batching, readiness (audit, PO drafts, reports, rate limit)
npm run evals     # 30-prompt eval set (tool + screen choice)
npm run dev       # wrangler dev on http://localhost:8787
curl http://127.0.0.1:8787/health
```

Local dev runs in **demo mode** (demo org "Acme Distributors", seeded data).
Connect any MCP client to `http://127.0.0.1:8787/mcp` (Streamable HTTP).
No sign-in is needed locally; in production an API key is required
(see Deploy).

> Troubleshooting: if `npm install` fails with `ENOSPC` (no space left),
> check where you cloned: on machines where `/tmp` is a small ramdisk,
> clone under your home directory instead of `/tmp` — the dependency
> tree needs roughly 600 MB.

## Deploy (needs Hamza's accounts — see "Status and handover" below)

```bash
cp .dev.vars.example .dev.vars   # fill DATABASE_URL (Neon pooled URL)
npx wrangler secret put DATABASE_URL
npx wrangler secret put STOCKROOM_API_KEYS   # JSON: {"<key>":"<orgId>"} or {"<key>":{"org":"<orgId>","role":"staff"}}
npm run deploy                    # -> https://learn-mcp-step-21.<subdomain>.workers.dev/mcp
```

Staging: `npm run deploy -- --env staging` →
`https://learn-mcp-step-21-staging.<subdomain>.workers.dev/mcp`
(test deploys here first; staging shares the Neon database, so treat
its data as real). Production: `npm run deploy -- --env production`.
See DEPLOY.md for the release checklist and rollback.

Then connect it in Claude (Settings → Connectors → Add custom connector)
and ChatGPT (Settings → Apps / custom MCP server), and take the
`claude.png` / `chatgpt.png` screenshots for the step folder.

## Screenshots

Pending — screenshots have not been taken yet. Planned before
submission, three screens chosen from intent in each client, against
production: `claude.png` / `chatgpt.png` (dashboard), `claude-2.png` /
`chatgpt-2.png` (low-stock alerts), `claude-3.png` / `chatgpt-3.png`
(purchase-order card, draft).

## Tools

| Tool | What it does | UI |
|---|---|---|
| `stockroom_greet` | Hello + signed-in company and role | — |
| `get_dashboard` | KPIs + value by category, top products, recent movements | Dashboard |
| `get_daily_briefing` | Morning briefing: KPIs, low stock + reorder cost, oversold, open POs/orders, recent movements | — |
| `get_inventory_report` | Period report: valuation, movements in/out/net, top movers, supplier spend | — |
| `get_audit_log` | Audit trail: who (manager/staff) did what, when; filter by action | — |
| `list_products` | Products + live stock (search/category/price/stock filters, sort) | Dashboard |
| `get_product` | One product by SKU or barcode: stock by location, reserved, available | — |
| `lookup_by_barcode` | Find a product by scanning its barcode | — |
| `add_product` | New product (+ initial stock, barcode, preferred supplier; manager) | — |
| `delete_product` | Delete a product + stock rows; open orders reserving it are cancelled; refused on an open PO; two-step confirm (manager) | — |
| `adjust_stock` | Add/remove stock (never below zero); reason code + document reference, recorded in the audit trail | Form |
| `move_stock` | Move qty between locations | — |
| `list_locations` / `add_location` | Storage locations (add = manager) | — |
| `get_low_stock` | Below minimum, lowest first, reorder suggestion + supplier | Alerts |
| `search_products` | Text search, best match first | — |
| `get_stock_history` | Stock movement log (every change, reason, time; filter by SKU) | — |
| `get_reorder_suggestions` | What to reorder, grouped by supplier, with estimated cost | — |
| `export_inventory_csv` | Full catalog + live stock as CSV text | — |
| `import_products_csv` | Bulk import from CSV; dry-run preview first, then confirm (manager) | — |
| `list_suppliers` / `add_supplier` / `delete_supplier` | Suppliers + terms (add/delete = manager; delete refused while referenced) | — |
| `get_supplier_performance` | Per-supplier: POs by status, spend actually received, units supplied, last PO | — |
| `create_purchase_order` | PO with a supplier — or `draft=true` for approval first; stock added only on receive (manager) | PO card |
| `submit_purchase_order` | Submit a draft PO (draft → ordered); a draft cannot be received (manager) | — |
| `list_purchase_orders` | POs, newest first | — |
| `receive_purchase_order` | Receive PO → stock in (manager; twice refused) | PO card |
| `cancel_purchase_order` | Cancel a draft/ordered PO; received POs cannot be cancelled (manager) | — |
| `create_order` / `cancel_order` | Customer orders reserve stock; cancel releases it | — |

Resources: `stockroom://catalog`, `stockroom://supplier-terms`,
`stockroom://low-stock`, `stockroom://inventory.csv`,
`skill://weekly-reorder-review`.
Prompts: `weekly-stock-check`, `weekly-reorder-review`.

## Roles

- **staff** — read everything, adjust/move stock, create/cancel customer
  orders. Cannot add/delete products, suppliers or locations,
  create/submit/receive/cancel purchase orders, or import CSV.
- **manager** — everything staff can do, plus the above.
- Roles come from the API key (`STOCKROOM_API_KEYS`), never from the
  client. In local demo mode the role is manager; add the header
  `x-stockroom-role: staff` to try the staff view. See SECURITY.md for
  the full matrix.

## Demo story (seeded data)

- `SKU-GAM-040` Nintendo Switch OLED: 5 in stock, 8 reserved by an **open**
  order → genuinely oversold. The server flags it; it never silently
  releases a paid order's reservation — a human decides.
- `SKU-PHN-011` Xiaomi Redmi Note 13 Pro: 0 in stock, 6 reserved by a
  **cancelled** order → reservation released, not oversold. Ask for the
  dashboard to see both.
- `SKU-WCH-019` Amazfit GTR 4: 0 in stock → out of stock, top of low-stock.
- Every seed product has a barcode (`8901234567101`–`...140`), specs and
  warranty in its description, and a preferred supplier; the seed PO
  `po_1001` (SoundWave: Q30 headphones + Sony XM5, ordered) is why the
  reorder suggestions skip the Q30. Sell price is on the product;
  supplier cost is recorded per PO line.

## Status and handover

Live since 11 Dec 2026: production + staging Workers, Neon connected,
tech catalog seeded (40 products / 441 units / $89,446.00), 31 tools,
89/89 tests, 42/42 live checks on both environments. Remaining before
submission: screenshots (`claude.png` / `chatgpt.png` + two more
screens each), demo + defence video links in NOTES.md, tag
`step-21-done`, then submit the form — only on Hamza's say-so.

Docs map: NOTES.md (design, evaluation, demo script, price, required
reading, reflection) · CLIENT.md (discovery, proposal, price, handover,
acceptance tests) · ARCHITECTURE.md (boundaries) · SECURITY.md (threat
model) · DEPLOY.md (environments, release checklist, rollback) ·
DISTRIBUTION.md (directory listing pack).

## Costs

$0 to build and demo: Cloudflare Workers free tier, Neon free tier,
no paid services. See CLIENT.md for what the product would cost to run
and what to charge for it.
