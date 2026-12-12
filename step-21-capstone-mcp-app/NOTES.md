https://learn-mcp-step-21.codewithhamza119.workers.dev/mcp

# NOTES.md — Stockroom Inventory (learn-mcp step 21 capstone)

**Live MCP URL (production):** `https://learn-mcp-step-21.codewithhamza119.workers.dev/mcp`
**Demo video:** recording pending (link will be added before submission)
**Defence video:** recording pending (link will be added before submission)
**Fork:** https://github.com/codewithhamza119/Learn-MCP
**Screenshots:** pending — not taken yet (`claude.png` / `chatgpt.png`,
plus two more screens per client, will be added in this folder before
submission).

Production runs on Neon Postgres (`STOCKROOM_DEMO=false`, API key
required) with the tech catalog seeded: 40 products / 441 units /
$89,446.00 (8 low, 2 out of stock, 1 oversold), 31 tools.
Staging (same code, for testing before a production deploy):
`https://learn-mcp-step-21-staging.codewithhamza119.workers.dev/mcp`

## What I built, in my own words

Stockroom's customers are small distributors and retailers — mobile and
laptop shops, electronics retailers, small warehouses. Their staff run
the stockroom by talking to Claude or ChatGPT: "what's low on stock?",
"add 20 Sony headphones, purchase received", "what should we reorder
this week?". The server answers in text *and* shows the right screen in
the chat — a dashboard, low-stock alerts, a stock form, a purchase-order
card. No separate back-office to open, no spreadsheets.

One Cloudflare Worker serves everything, stateless: every request builds
a fresh MCP server, and the company (and the staff/manager role) comes
from the request's API key, never from what the model types. Business
data lives in Neon Postgres (3NF, `org_id` on every row). Locally,
without a database URL, an in-memory store with the same interface
serves seeded demo data so the app can be tested end to end with zero
accounts.

Beyond the required core I added, on my own initiative: dashboard
analytics (stock value by category, top products, recent movements), a
daily briefing, period inventory reports, CSV export + bulk import with
a dry-run preview, a full audit trail of who changed what, barcode
lookup, reorder suggestions grouped by supplier, supplier performance,
a draft → approve → receive purchase-order lifecycle, per-company rate
limits, and advanced search/filter/sort. Every extra is working code
with tests, not a mock — each is justified under "Extra rows" below.

## Design choices

- **Stateless `createMcpHandler` + per-request server factory** (agents /
  MCP SDK v2, protocol 2026-07-28). No `McpAgent`/Durable-Object sessions:
  the 2026 guidance says `McpAgent` is feature-frozen; stateless is simpler
  and scales without session state.
- **Auth v1 = API key per company** (`Authorization: Bearer <key>`,
  `STOCKROOM_API_KEYS` secret). This is the honest minimum for the
  hackathon clock. Better Auth + D1 + organization plugin (step 4) is the
  documented upgrade: same org-scoping rule, real sign-in + SSO instead of
  keys. Roles (staff vs manager) are enforced server-side on top of the
  keys — see SECURITY.md for the matrix.
- **Tenant isolation in code, not in the prompt.** Every store method takes
  `orgId`; every query filters by it. `test/tenant.test.ts` proves a second
  company cannot see, change, or order from the first company's data.
  RLS policies are written in the migration as defense-in-depth for a
  future per-org database role.
- **Safety enforced in code.** Negative stock is refused; receiving a
  purchase order twice is refused (stock is never double-added); a paid
  order's reservation is never auto-released — oversell is flagged for a
  human (see the demo story in README.md). The CSV import writes nothing
  until a dry-run preview is confirmed (two-call pattern, step 16).
- **Widgets are single-file HTML** (esbuild bundle, no external resources)
  via the official `@modelcontextprotocol/ext-apps` APIs, nothing
  Claude- or ChatGPT-specific. Every app tool also returns text, so
  text-only clients get the full answer.

## Architecture

Boundaries (see ARCHITECTURE.md; `scripts/check-architecture.sh` enforces
them — run it before every deploy):

- Only `src/store.ts` imports the Neon driver. Tools never touch the
  database; they call the `Store` interface.
- Only `src/index.ts` resolves auth (API key → org + role). No tool,
  resource or prompt ever takes a company or user ID as input.
- Only `src/server.ts` defines tools, resources and prompts.
- Widgets are static HTML built by esbuild; they only render
  `structuredContent` the server sends, and every tool call they trigger
  is re-checked against the caller's company server-side.
- No state is kept in the Worker's memory between requests, except the
  local-dev MemoryStore (a stand-in for the database, like a connection
  pool), the static widget HTML, and the per-company rate-limiter
  counters (per isolate — see Known limits).

```mermaid
flowchart LR
    subgraph Clients
        C[Claude]
        G[ChatGPT]
    end
    C -- "Streamable HTTP /mcp<br/>Bearer API key" --> W
    G -- "Streamable HTTP /mcp<br/>?api_key= test key" --> W
    subgraph W[Cloudflare Worker — stateless]
        A[resolveOrg: key → org + role] --> R[per-company rate limit]
        R --> S[createMcpHandler<br/>fresh McpServer per request]
        S --> T[31 tools · 5 resources · 2 prompts]
        T --> U[4 widgets as ui:// HTML]
    end
    T -- "Store interface<br/>(only src/store.ts imports the driver)" --> N[(Neon Postgres<br/>3NF, org_id on every row)]
    T -. local dev / tests .-> M[(MemoryStore<br/>seeded demo data)]
```

Data model (3NF, `db/migrations/001_init.sql` + `002_barcodes_suppliers.sql`
+ `003_audit_events.sql`): organizations → products (barcode,
supplier_id) → stock (product × location) + stock_movements +
audit_events (who did what, when) + orders (reservations) + suppliers →
purchase_orders + po_items. `org_id` on every business table; every
query filters by it.

## Capstone requirements — Core rows (all implemented)

| Requirement | How it is implemented |
|---|---|
| Remote server, good tools | 31 tools, Zod schemas, annotations, recoverable errors (`isError`, never a thrown 500) |
| Sign-in, many companies | API key per company → org + role (staff/manager); manager gates on add/delete product and supplier, create/submit/receive/cancel PO, add location, CSV import. Better Auth + D1 is the documented upgrade (needs real accounts) |
| Tenant isolation everywhere | org from auth only; every query filtered by org_id; cross-tenant suite + barcode/CSV/history/audit also org-scoped; no tool takes an org ID |
| Business data | 3NF Neon schema, migrations 001–003, NeonStore + MemoryStore behind one interface |
| Screens in the chat | 4 widgets (dashboard incl. analytics, adjust-stock form, low-stock alerts, PO card), model-chosen by intent via `ui` metadata; same widgets in Claude and ChatGPT |
| Safe against attack | SECURITY.md threat model; parameterized queries; manager gates; CSV two-call confirm; injection test; per-company rate limit; no secrets in git (`.dev.vars.example` only) |
| Proven and observable | 89 tests (store/tools/tenant/extras/evals/readiness/auth); 30-prompt eval set (`npm run evals`); 42/42 live checks against staging and production; one JSON log line per request (`wrangler tail`) |
| Production | Staging + production Workers; DEPLOY.md release checklist + rollback; `scripts/check-architecture.sh` boundary check |
| A price | $49/mo per company (app + weekly review) / $29 per completed review / $99 one-off CSV setup — CLIENT.md + below |

## Capstone requirements — Extra rows (chosen)

Each extra states the client need, why something simpler is not enough,
and what it costs to run (all $0 on free tiers at demo scale).

1. **Reference data and starter prompts (step 3).** Need: staff ask the
   same questions every week; the model needs the catalog, supplier terms
   and the weekly check as first-class context. Simpler (plain tools)
   is not enough because resources are attachable context the model can
   cite without a tool call. Cost: $0.
2. **Know-how — weekly reorder review skill (step 10).** Need: the reorder
   review is a repeatable procedure, not a single question; new staff
   should follow the same steps. Simpler (a prompt) is not enough because
   a skill is a reusable playbook the model can invoke by name, with the
   per-company playbook served only to that company. Cost: $0. Fallback:
   the `weekly-reorder-review` prompt does the same job in clients that
   do not support Skills over MCP yet.
3. **Background work — CSV import (step 12).** Need: a distributor's
   existing catalog is hundreds of rows in a spreadsheet; typing them one
   by one is not a product. Simpler (one-by-one `add_product`) is not
   enough at that volume. Queues are the full step-12 answer; this build
   does a synchronous import (≤200 KB, per-row errors reported, dry-run
   preview first) because the client's catalogs fit in one call and a
   queue would add a binding, a consumer and a dead-letter queue for no
   customer benefit yet. Cost: $0. Queue plug-in point is documented in
   NOTES/DEPLOY if a customer brings a 10,000-row price list.
4. **Dashboard analytics, stock audit log, barcodes, reorder suggestions,
   advanced search (my own extras, beyond the step-21 table).** Need:
   a manager asks "where is our money sitting?" (value by category),
   "who changed this stock?" (audit log), warehouse staff scan boxes
   (barcode), and Monday's question is always "what do I order and from
   whom, and what will it cost?" (reorder suggestions grouped by
   supplier). Simpler (KPIs + low-stock list only) answers none of those.
   Cost: $0 — all computed from data the server already holds.

5. **Audit trail, daily briefing, reports, supplier performance, PO
   approval lifecycle (readiness extras).** Need: a distributor's owner
   asks "who changed this stock?", "what needs my attention this
   morning?", "what did we spend with each supplier?" — and wants a
   purchase order approved before money moves (draft → submit →
   receive; a draft cannot be received). Simpler (movement log + KPIs
   only) cannot name the actor, summarise the day, or stop an
   unapproved order being received. Cost: $0 — one `audit_events`
   table and read-only aggregations over data already held.

## Extra rows left out (one line each)

- **Company sign-in (SSO):** no customer has asked to sign in with their
  own identity provider yet.
- **Enterprise tier (dedicated Neon database):** no customer requires a
  dedicated database yet; shared tables + org scoping cover the brief.
- **Search by meaning (pgvector):** ranked text search answers the
  catalog questions today; embeddings need Workers AI + pgvector setup
  and a measured retrieval set first.
- **Fast, slightly stale data (KV cache):** catalogs are small; Neon
  answers in milliseconds, so a cache would add staleness for no gain.
- **Consistent per-user state (Durable Objects):** PO drafts live in
  Neon (draft → submit → receive), so no draft must survive in Worker
  memory; the rate limiter is per-isolate today and a Durable Object
  per company is the documented upgrade for a strongly consistent
  global limit.
- **Multi-step job with waiting (Workflows):** PO approval is a manager
  tap in the chat, not a workflow with waits and reminders, at this size.
- **Long-running work (Tasks):** the month-end valuation is an on-demand
  dashboard number, not a tracked background report, for now.
- **Telling the client when something happens (Events):** no subscriber
  exists yet; the client checks the dashboard and low-stock screen.
- **Self-serve plans and billing (Stripe):** a bespoke build for one
  client is invoiced, not self-served; Stripe test mode is the step-20
  upgrade when Stockroom sells to many companies directly.
- **Directory listing:** DISTRIBUTION.md holds the submission pack
  (description, tags, screenshots list); nothing is submitted yet.

## Steps 1–21 coverage (summary)

| Steps | Status |
|---|---|
| 1 Hello world, 2 Tool design | Done — 31 tools, Zod schemas, annotations |
| 3 Resources & prompts | Done — catalog, supplier terms, low-stock, inventory CSV, 2 prompts |
| 4 Auth | Partial — API-key auth + roles now; Better Auth/SSO deferred (needs real accounts) |
| 5 Relational DB, 6 Neon production | Done — 3NF schema, migrations 001–003, Neon live in production (11 Dec 2026) |
| 7 Multi-tenancy | Done — org scoping + cross-tenant suite |
| 8 Semantic search (pgvector) | Ranked text search now; pgvector + embeddings documented as next step |
| 9 Generative UI (MCP Apps), 19 Dashboard | Done — 4 widgets, dashboard KPI + analytics |
| 10 Skills over MCP | Done as a playbook resource + prompt (Skills extension still rolling out; plain-tool fallback works) |
| 11 Durable Objects, 12 Queues, 13 Workflows, 14 Tasks, 15 Events | Left out except CSV import (sync, see above) — no client need yet; plug-in points documented |
| 16 Security hardening | Done — SECURITY.md, validation, least-privilege tools, manager gates, two-call CSV confirm, injection test |
| 17 Testing & observability | Done — 89 tests + 30-prompt eval set + 42/42 live checks + structured request logs |
| 18 Deploy & test | Done — staging + production live, DEPLOY.md checklist + rollback |
| 20 Billing & distribution | Pricing in CLIENT.md; Stripe checkout deferred; DISTRIBUTION.md pack written |
| 21 Capstone | This app |

## Evaluation results

| Check | Result | When |
|---|---|---|
| Automated suite (`npm test`) | **89/89 pass** (10 files: store, tools over real MCP, tenant isolation, extras, evals, Neon batching/bootstrap, readiness, query-param auth) | 11 Dec 2026 |
| Scripted eval set (`npm run evals`, 30 prompts) | **30/30 pass** — expected tool + screen exists, canned call returns the expected result, including the refusal case (remove 999 USB-C cables → error, stock unchanged) | 11 Dec 2026 |
| Live checks vs staging (`scripts/live-check-remote.mjs`) | **42/42 pass** | 11 Dec 2026 |
| Live checks vs production (same script) | **42/42 pass** — dashboard 40 products / 441 units / $89,446.00, 8 low, 2 out, 1 oversold; briefing, report, supplier performance, audit-after-adjust, draft PO lifecycle | 11 Dec 2026 |
| Cross-tenant suite | Pass — a second company cannot see, change, or order from the first company's data | in `npm test` |
| Architecture boundary check | `scripts/check-architecture.sh` clean | 11 Dec 2026 |

Manual pass: a full recorded 30-prompt manual pass in both clients
(first-pass vs final tool choice per prompt) has **not** been run yet —
the prompts are in `test/eval-set.json`, and the scripted eval above
covers the same set. I am not claiming a manual score I did not record.

## Setup steps

Prerequisites: Node.js 24+, npm. No accounts needed locally.

```bash
cd step-21-capstone-mcp-app
npm install
npm run build     # required on a fresh clone (widgets are build output)
npm test          # 89 tests
npm run evals     # 30-prompt eval set
npm run dev       # http://localhost:8787 — /health, /mcp (Streamable HTTP)
```

Deploy: `cp .dev.vars.example .dev.vars`, set `DATABASE_URL` (Neon
pooled string) and `STOCKROOM_API_KEYS`, `npx wrangler login`,
`npm run deploy` (production) or `npm run deploy -- --env staging`.
Full checklist + rollback: DEPLOY.md.

## Demo script (≤3 min video)

1. "Show me the inventory dashboard" — KPI cards (40 products / 441
   units / $89,446.00), value-by-category, top products, recent
   movements. Note the oversold Nintendo Switch OLED (5 in stock, 8
   reserved) — flagged for a human, never silently released. (30s)
2. "What's low on stock?" — low-stock alerts, lowest first (Amazfit
   GTR 4 out of stock on top), with reorder quantities and suppliers. (30s)
3. "What should we reorder this week?" — suggestions grouped by
   supplier, estimated total $17,601.00; the Anker Q30 headphones are
   skipped because they are already on open PO `po_1001` — nobody
   orders twice. (30s)
4. "Add 20 Sony headphones, purchase received" — stock 6 → 26, written
   to the audit trail with reason code + reference; then "Remove 999
   USB-C cables" — refused, stock unchanged. (45s)
5. "Create a draft purchase order with SoundWave Electronics for 20
   Anker Soundcore Q30 at $55 — I'll approve it first" — PO card in
   draft; a draft cannot be received; submit it, receive it, stock
   rises; receive again — refused. Close with the price: $49/month
   per company. (45s)

## Price

- **$49/month per company** — app + weekly reorder review included.
- **$29 per completed reorder review** — service-only, no app.
- Setup (import existing catalog from CSV): one-off **$99**.
- Running cost at demo/small scale: **$0/mo** (Cloudflare Workers free
  tier + Neon free tier). First paid step would be Neon Scale ($19/mo).
  See CLIENT.md for the cost math.

## Known limits and fallbacks

- **Auth is API keys, not sign-in.** Better Auth + D1 + organization
  plugin (step 4) is the upgrade; the org-scoping rule stays the same.
  ChatGPT's custom-MCP form cannot send a Bearer header, so it uses a
  dedicated test key in the URL (`?api_key=`) — test-only, revoked
  after grading; Claude uses the header.
- **RLS policies are written but not enabled** — queries run as the
  Neon owner role and isolation is enforced in code (org_id filter on
  every query, proven by the cross-tenant suite). Enable RLS when a
  per-org database role exists.
- **Rate limit is per-isolate** (in-memory fixed window, 120 req/min
  per company). Workers run many isolates, so it is a guard, not a
  global quota; a Durable Object per company is the upgrade.
- **Search is ranked text search**, not pgvector semantic search.
- **Text-only fallback:** every app tool also returns a full text
  answer, so a client without MCP Apps still gets the result; the
  `weekly-reorder-review` prompt covers clients without Skills.
- **No Stripe checkout** — a bespoke build for one client is invoiced;
  DISTRIBUTION.md holds the directory pack for when it sells widely.

## Required reading (capstone)

I read "Sell the work, not the software" and the three pages after it
(how AI-native firms change industries; how to start such a firm; the
numbers and the risks). The argument that decided my first service: sell
the finished work, not the tool — the price follows the result, the
sign-off is the product, and the best first industries are work that is
already outsourced, repeats weekly or monthly, has a checkable result,
ends in one priced deliverable and needs no licence I cannot get.
The weekly reorder review fits all six: distributors already do it every
Monday, the result (a proposed purchase order per supplier) is checkable
against stock, and a manager signs it off. So the first service I would
sell is the **weekly reorder review as a done-for-you service** — Stockroom
runs the review for a distributor every Monday, proposes the orders, and
the distributor just confirms. Sell it to small distributors and
retailers (5–50 staff) who already buy from wholesalers on WhatsApp.
Price: **$29 per completed reorder review**, or **$49/month per company**
for the app + review (see CLIENT.md for the cost math). Sell first,
automate second, scale third: one paid pilot, then the numbers, then
more clients on the same standard service — and never reuse one client's
data for another (the pages' own warning: one client's data reaching
another is the fastest way to lose every client at once, which is why
tenant isolation is tested on every release here).

## Release log — 10 Dec 2026: first-boot schema wiring (staging)

- `NeonStore.ensureSchema()` existed but was never called, so the "migrations on first boot" in DEPLOY.md did not happen. The Worker fetch handler now calls `store.ensureOrg(org)` on every `/mcp` request (a failure is logged as `ensure_org_failed` and the MCP handshake still proceeds). The DDL mirrors `db/migrations/001_init.sql` + `002_barcodes_suppliers.sql`, including the lookup indexes, and is cached per isolate so warm requests pay nothing. Covered by `test/worker-entry.test.ts` (5 tests: health, 404, 21 tools over real Streamable HTTP, `list_products` through the entry, 401 without a key). Full suite 40 tests + evals green.
- Neon wiring is BLOCKED on the secret, not the code. The Neon connection string is saved as the `custom.neon` connector, but its surrogate does not swap into Cloudflare API requests, so `DATABASE_URL` set that way reaches the Worker as the literal surrogate and the driver rejects it (`Wrong URL scheme or missing user, host or database`). The bad secret was deleted again and staging is back on the in-memory demo store (verified: 21 tools, 8 seeded products). Fix options: re-register the credential with `api.cloudflare.com` among its hosts and re-set the secret, or get the value to the Worker another way. Do not claim Neon is connected until a database-backed tool call returns real rows.

## Release log — 10 Dec 2026 ~05:45 PKT: Neon re-verify after re-registration (staging, BLOCKED again)

- The `custom.neon` credential was re-registered with `api.cloudflare.com` among its hosts, so the surrogate was expected to swap into the Cloudflare Secrets API call this time. `cf_set_database_url.py` ran again and the API returned success.
- Re-verify FAILED the same way: `/health` PASS, 21 tools PASS, but `list_products`, `get_dashboard` and `get_stock_history` all return `isError: true`. `wrangler tail` shows `ensure_org_failed` with `Wrong URL scheme or missing user, host or database in connection parameters` (00:44:23Z) — the stored value is still not a valid Postgres URL, i.e. the literal surrogate was stored again, so the swap did not happen even after the re-registration.
- Root cause NOT proven from this machine: authd exposes no endpoint to list a credential's registered hosts, so it cannot be confirmed whether `api.cloudflare.com` is actually registered for `custom.neon`. One likely cause is that the re-registration returned `already_connected` without `reconnect: true`, which leaves the old host list unchanged. The other possibility is that Sentinel only swaps surrogates in headers (the placement), not in JSON request bodies.
- Production deploy NOT done — it depends on Neon working. The bad `DATABASE_URL` secret was deleted again and staging is back on the in-memory demo store (verified: `list_products` returns the 8 seeded products, no error). Do not retry the same helper loop without first proving the host registration or using a different delivery route for the value.

## Release log — 11 Dec 2026: Neon connected, seed, production live

- Hamza set `DATABASE_URL` on staging via the Cloudflare dashboard (version 11, deployed to 100% via API). MCP check: 21 tools, dashboard 0 products / 0 units = real empty Neon DB live.
- Seed: 8 products / 254 units / $1,619.20 via CSV import + `add_product`. Found + fixed a real bug: fresh Neon orgs never created locations, so stock was silently dropped — `NeonStore.ensureOrg` now bootstraps 4 default locations (Main Warehouse, Shelf A1, Shelf A2, Cold Room), covered by `test/neon-bootstrap.test.ts`.
- Production `learn-mcp-step-21` deployed 11 Dec 2026 (version 3, `STOCKROOM_DEMO=false`); `DATABASE_URL` set via dashboard (the script-set value stored the literal surrogate — dashboard paste is the only working route). Remote live checks 30/30 pass against production (`scripts/live-check-remote.mjs`): dashboard 8/254/$1,619.20, barcode, reorder $858.40, CSV, adjust/history, overdraw refused, staff rules.
- Full suite: 42/42 tests pass, evals 2/2, `tsc --noEmit` clean.

## Release log — 11 Dec 2026: `?api_key=` test auth for ChatGPT (production)

- ChatGPT's custom MCP form has no Bearer/API-key field (OAuth or no auth
  only — verified against OpenAI docs and the live form), so the server now
  also accepts the same API key as `?api_key=` on the `/mcp` URL.
  `extractApiKey()` in `src/server.ts` reads the Bearer header first, else
  exactly `api_key` (no other parameter name). Lookup is constant-time
  over every configured key in `STOCKROOM_API_KEYS`; the key is never
  logged. Bearer behaviour is unchanged, and the header wins when both are
  sent. `src/index.ts` uses the same extractor for the MCP `authInfo`
  token. Staging untouched (demo mode, no keys).
- A dedicated ChatGPT test key was issued for `org_acme` (manager) and
  saved only outside the repo (entry in the `STOCKROOM_API_KEYS` map, set
  on production via a local script). No key value is written anywhere
  in the repo. REVOKE this key after the ChatGPT test.
- To connect in ChatGPT: chatgpt.com/plugins → Add → "Add custom MCP
  server" → URL `https://learn-mcp-step-21.codewithhamza119.workers.dev/mcp?api_key=<dedicated test key>`
  → Authentication: No authentication. (The key travels in the URL, so it
  is test-only: use the dedicated key, never the manager key.)
- Tests: new `test/auth-query-param.test.ts` (10 tests: manager/staff via
  query, wrong key 401, no key 401, Bearer still works, header wins, other
  param names refused, handshake over the real entry). Full suite 52/52
  pass, `tsc --noEmit` clean, `scripts/check-architecture.sh` clean.
- Pushed to the fork (commit `11d6fab5`, main) and deployed to production
  (version `487c27ff`, 100%). Live verified against production: /health OK,
  no key 401, wrong query key 401, query-param key lists 21 tools and
  dashboard 8 products / 254 units / $1,619.20 as org_acme manager, old
  Bearer manager key still lists 21 tools + dashboard.

## Release log — 11 Dec 2026: professional polish + tech catalog (staging 30ab67d1 / production a5f4637f)

- **Dashboard-card timeout (ChatGPT) — root cause + fix.** The four MCP Apps widgets registered `ontoolresult`/`ontoolinput` handlers but never called `app.connect()`, so the `ui/initialize` handshake never happened. Claude tolerates a missing handshake; ChatGPT waits for it and times the card out. All four widgets now call `app.connect().catch(...)` after registering handlers; static render still stands if the host never answers. Not yet re-tested in ChatGPT (needs the live browser) — see "still to verify" below.
- **Tech catalog replaces the 8-product grocery seed** (full replacement, per the 11 Dec steer): 40 products, 8 categories, 5 suppliers, 4 locations; specs + warranty + serial-tracking in `description` (the product model has no cost field — supplier cost lives on PO lines, `unitPrice`). Live figures, verified on staging AND production (shared Neon DB): **40 products / 441 units / $89,446.00; low 8, out 2 (SKU-PHN-011, SKU-WCH-019), oversold 1 (SKU-GAM-040: 5 in stock, 8 reserved), open orders 1, open POs 1 (po_1001, SoundWave, $3,900)**. Top category Laptops $26,824; top product SKU-LAP-003 Dell XPS 14 $6,495. Reorder this week $17,601.00.
- **Live bug found + fixed: `NeonStore.listProducts` burst.** It fired 2 Neon queries per product concurrently (`Promise.all`) — fine at 8 products, hard-fails at ~29. Stock + reservations for a page now come from 2 aggregate queries (3 sequential total, any catalog size); `limit` is honoured before the work. Regression test in `test/neon-bootstrap.test.ts`. Verified live after redeploy.
- **New tools — 21 → 26.** `delete_product` (manager, two-step confirm; cancels open orders reserving it, refused on a draft/ordered PO), `cancel_purchase_order` (manager), `delete_supplier` (manager, two-step confirm; refused while referenced by any product or PO), `list_locations` + `add_location` (manager). The last two closed a real gap found during the re-seed: the live DB still had the old location set (ensureOrg only bootstraps a fresh org), so `move_stock` to "Secure Cabinet" failed — locations are now manageable via tools, and `scripts/reseed-live.ts` creates any missing seed location first. `import_products_csv` now accepts an optional `description` column.
- **Reseed script** (`scripts/reseed-live.ts`, idempotent): cancel open POs → delete non-seed products (confirm) → delete orphan suppliers → add missing locations/suppliers → import the 40-row tech CSV in 5-row batches with single-row retries → move stock to seed locations → recreate the demo story (oversold order + open PO) only if none open → verify dashboard figures, exit 1 otherwise. Live re-seed result: `RESEED OK`, dashboard 40/441/$89,446, low 8, out 2, orders 1, POs 1, oversold 1. One leftover: the old supplier "Karachi Wholesale Traders" is kept — the cancelled grocery PO still references it and `delete_supplier` intentionally refuses while ANY PO references a supplier (PO history integrity; `list_purchase_orders` inner-joins suppliers).
- **Tests: 74/74 pass (9 files), evals 2/2, `tsc --noEmit` clean, `scripts/check-architecture.sh` clean.** Remote live checks 30/30 pass against staging AND production (`scripts/live-check-remote.mjs`, manager key). Deploys: staging version `30ab67d1`, production version `a5f4637f`.
- **Docs:** `APP-README.md` (26-tool table, tech demo story, screenshots note), `CLIENT.md`, `SUBMISSION-CHECKLIST.md`, `DEPLOY.md` updated; new `api-tool-reference.md` (one page) + `example-conversations.md` (3 worked conversations) under the goal files folder. Video scripts rewritten to the tech catalog. Videos rendered on the VM (ffmpeg + PIL, navy/gold cards, timed to the scripts): demo 2m45s, defence 8m30s — visual tracks with the voiceover lines as captions; no TTS exists on the VM and no browser screenshots were available, so the voiceover + real screen recordings are still to be added by Hamza.
- **Known deviations (documented, not silently fixed mid-deadline):** Zod schemas use bare shapes (SDK v2 deprecates them in favour of `z.object(...)` — existing style kept). Auth is API-key-per-company (step-4 Better Auth + D1 is the documented upgrade). Rate limiting: the polish note said "no in-memory limiter was added" — REVISED 11 Dec (readiness pass): an in-memory per-company limiter now ships (`src/rate-limit.ts`, 120 req/min default, `STOCKROOM_RATE_LIMIT_PER_MIN` override, 429 + `Retry-After: 60`); the Durable Object version (step-11 pattern, one object per company, strongly consistent global limit) remains the documented upgrade, because Workers run many isolates and the in-memory counter is per isolate.
- **Still to verify (needs the live browser):** re-test the ChatGPT dashboard card after the `connect()` fix; retake `claude.png` / `chatgpt.png` screenshots in the step folder after the re-seed; record the voiceover over the two video tracks. DO NOT SUBMIT — the form is open but empty; only Hamza says submit. Do NOT revoke the ChatGPT test key yet.

## Release log — 11 Dec 2026: real-world readiness pass + widget data fix (staging d841b203 / production aacbac35)

Hamza's order (voice, ~06:45 PKT): this must NOT read as a student/university project — it must be a product big companies and institutions would professionally use. Gap analysis vs real inventory systems (Zoho Inventory, inFlow, Sortly, electronics retailer/distributor systems), then the top gaps that fit deadline day.

### ChatGPT "No product data yet" — root cause + fix (TOP PRIORITY)

Re-test 11 Dec ~06:47 PKT: after the `app.connect()` fix the card opened ("Opened Inventory Dashboard") but showed "No product data yet — ask for the dashboard or product list" while the text summary was correct (40/441/$89,446). **Root cause: all four widgets read `params.result.structuredContent` in `ontoolresult` — but per the MCP Apps spec (`McpUiToolResultNotification.params: CallToolResult`, confirmed in the installed `@modelcontextprotocol/ext-apps@2.0.4` source) the notification params ARE the CallToolResult, so `params.result` is always `undefined` and the widget rendered the empty state forever, in every host.** The handshake fix only fixed the timeout; the data path was never wired. The Claude test never caught it because it verified the text summary, not the widget rendering. **Fix:** shared `toolResultStructured()` / `toolResultText()` helpers in `src/widgets/common.ts` (spec shape first, wrapped shape as fallback) used by all four widgets. **Belt-and-braces:** the dashboard and low-stock widgets self-fetch their read-only tool (`get_dashboard` / `get_low_stock`) via `app.callServerTool()` 1s after connect if no result arrived — so the card shows data even if a host never delivers `ui/tool-result`. The adjust-stock widget also sends `reason_code` now. Re-test in ChatGPT still pending (needs the live browser).

### Gap analysis (ranked by judge/demo importance × fits-today)

| Gap vs real systems | Before | Now |
|---|---|---|
| Audit trail (who changed what, when) | movements only, no actor | **DONE** — `audit_events` table (migration 003 + `ensureSchema`), `get_audit_log` tool, every mutation audited (awaited inside the handler — a fire-and-forget write after the response is dropped when the Worker isolate suspends, verified live 11 Dec; a failed audit write never fails the mutation); actor = key role (manager/staff) |
| Stock adjustment reason codes | free text only | **DONE** — optional `reason_code` enum (sale/purchase/damaged/returned/recount/shrinkage/transfer/adjustment/other) + `reference` (PO/order/invoice); stored as `[sale] … (ref: …)`; old free-text still works |
| Low-stock alerts digest | `get_low_stock` only | **DONE** — `get_daily_briefing`: KPIs + low stock with reorder cost ($17,601) + oversold + open POs/orders + recent movements in one call |
| Reports / export | CSV export only | **DONE** — `get_inventory_report` (period valuation, movements in/out/net, top movers, lifetime supplier spend) |
| Supplier performance | none | **DONE** — `get_supplier_performance`: POs by status, spend actually received, units supplied, products linked, last PO |
| PO lifecycle | `draft` status existed but unreachable; a draft could be received | **DONE** — `create_purchase_order` accepts `draft=true`; new `submit_purchase_order` (draft → ordered, manager); `receive_purchase_order` refuses drafts ("submit it first") in both stores |
| Move-stock logging | MemoryStore logged, NeonStore did not | **DONE** — NeonStore `moveStock` now inserts the delta-0 movement |
| Rate limiting | none | **DONE** — in-memory per-company fixed window (see deviation note above); DO version documented as the upgrade |
| Proper auth (Better Auth + D1) | API keys per company | NOT TODAY — needs D1, OAuth setup, UI; documented follow-up (step-4 pattern) |
| User management | API keys with roles only, no user CRUD | NOT TODAY — needs Better Auth first; documented follow-up |
| Data backup | CSV export only, no full backup | NOT TODAY — weekly catalog export is in CLIENT.md; a full backup export (products + stock + POs + audit) is a follow-up |
| Serial numbers | descriptions say "Serial-tracked" but no serial data model | NOT TODAY — needs a serials table + receive/assign flow; documented follow-up |
| Supplier lead time | not computable | NOT POSSIBLE YET — received POs carry no `received_at` timestamp; storing one is a follow-up (also makes supplier spend period-scoped) |

### Tools: 26 → 31

New: `get_audit_log`, `get_daily_briefing`, `get_inventory_report`, `get_supplier_performance`, `submit_purchase_order`. `create_purchase_order` gains `draft`; `adjust_stock` gains `reason_code` + `reference`.

### Verification (this pass)

- **Tests: 89/89 pass (10 files)** — new `test/readiness.test.ts` (13 tests: widget unwrapper, audit trail + staff role, reason codes, PO draft lifecycle, briefing figures, report + spend-after-receive, supplier performance, rate limiter). Tool-count assertions updated to 31 in `test/tools.test.ts`, `test/auth-query-param.test.ts`, `test/worker-entry.test.ts`.
- `npm run build` (widgets + `tsc --noEmit`) clean; `scripts/check-architecture.sh` clean.
- `ARCHITECTURE.md` boundaries 5–7 updated (rate-limiter module state, audit-trail rule, rate-limit step in the data flow).
- `scripts/live-check-remote.mjs` updated to 31 tools + new checks (briefing, report, supplier performance, audit-log-after-adjust, reason code + reference in history, draft PO lifecycle create → receive-refused → submit → cancel with dashboard unchanged). **Live checks: 42/42 pass on staging AND production** (staging version `d841b203`, production `aacbac35`). One real bug found live and fixed in this pass: the first staging run failed only on "audit log records the adjustment" — the audit write was fire-and-forget after the response and the Worker isolate was suspended before the Neon round-trip landed (0 events, no error logged). Fix: the audit write is now awaited inside the handler (still never fails the mutation); verified live with a probe adjust → event present.
- **Docs:** `APP-README.md` rewritten for positioning (target users: mobile/laptop shops, electronics retailers, distributors, small warehouses; "Who uses this" section; 31-tool table), `SUBMISSION-CHECKLIST.md` addendum, goal files `api-tool-reference.md` + `example-conversations.md` updated with the new tools.
- **Still to verify (needs the live browser):** ChatGPT dashboard card re-test after the data fix; `claude.png` / `chatgpt.png` retakes; voiceover + real screen recordings (Hamza). DO NOT SUBMIT — only Hamza says submit. Do NOT revoke the ChatGPT test key yet.

## Release log — 11 Dec 2026: dashboard stale empty-state fix (staging 8007d987 / production 4e81573a)

ChatGPT browser re-test 11 Dec ~07:17 PKT: the dashboard card finally showed real data, but a stale grey line "No product data yet — ask for the dashboard or product list." still sat at the very bottom, below "Recent stock movements". **Root cause:** the empty state in `src/widgets/dashboard.entry.ts` was gated on `products.length` — but `get_dashboard` never returns a `products` array (only KPIs, value-by-category, top-by-value, recent movements; the product table comes from `list_products`), so the line rendered under every populated dashboard. **Fix:** a `hasData` flag (any KPI / product / category / top-product / movement present after a tool result arrived) — the line now renders only when genuinely no data has arrived; with data present it renders nothing. Same class of bug in `src/widgets/low-stock.entry.ts`: before any result arrived it already claimed "Nothing is low on stock" — now shows "Loading low-stock alerts…" until the first result lands. `po-card` (gated on `po.id`) and `adjust-stock` (no empty state) were checked and needed no change.

- **Tests: 89/89 pass (10 files), evals 2/2, `tsc --noEmit` clean, `scripts/check-architecture.sh` clean.**
- **Live checks: 42/42 pass on staging AND production** (`scripts/live-check-remote.mjs`, manager key, exit 0 both) — dashboard figures unchanged: 40 products / 441 units / $89,446.00, low 8, out 2, oversold 1, open orders 1, open POs 1.
- Deploys: staging version `8007d987`, production version `4e81573a`.
- **Still to verify (needs the live browser):** ChatGPT dashboard card re-test after this fix (the stale line should be gone); `claude.png` / `chatgpt.png` retakes; voiceover + real screen recordings (Hamza). DO NOT SUBMIT — only Hamza says submit. Do NOT revoke the ChatGPT test key yet.

## Reflection

- **What I learned:** MCP Apps is one standard (`ui://` resources + the
  `App` bridge), not two — the same widget works in Claude and ChatGPT
  with only the official ext-apps APIs; and the hardest part is not the
  tools, it is the trust boundary: the company must come from auth, and
  safety rules (no negative stock, no double receive, no receiving a
  draft) must live in code, because the model will happily do what a
  prompt says.
- **What was hard and how I got past it:** three live bugs taught me
  more than the build — widgets that never called `app.connect()`
  (ChatGPT timed the card out), widgets reading
  `params.result.structuredContent` when the spec sends the result as
  the params themselves (empty card, correct text), and an audit write
  fired after the response that the Worker isolate dropped when it
  suspended. Each was found by testing in the real client / live
  server, fixed at the root, and locked in with a regression test.
- **What I will learn next on my own:** Better Auth with the
  organization plugin + D1 to replace API keys with real sign-in, then
  pgvector semantic search over supplier terms and the catalog, measured
  with a retrieval question set.
