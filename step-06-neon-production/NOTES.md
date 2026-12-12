# NOTES.md — Step 06: Production Data Tools on Neon

**Live MCP URL:** https://learn-mcp-step-06.codewithhamza119.workers.dev/mcp
(deployed 12 Dec 2026 as Worker `learn-mcp-step-06`; `/health`, tools/list, live `list_orders` page and `get_sales_summary` verified by curl.)

## What is actually built and live

- `list_orders`: filters (customer, date range, minimum total) + keyset
  cursor pagination (`nextCursor`, stable under inserts, no OFFSET).
- `get_sales_summary`: revenue + order count grouped by month/product/customer.
- `create_order`: validated and transactional — customer and every product
  must belong to the caller's company, quantities checked, duplicate lines
  refused; any failure creates nothing (SQL twin is a single atomic CTE
  statement in `src/orders.ts`).
- `get_order` refuses another company's id with the same message as an
  unknown id (no existence leak).
- Migrations 001–002 (staging → 3NF, carried from step 05) +
  `003_rls_least_privilege.sql`: least-privilege `stockroom_connector` role
  (no BYPASSRLS, no DDL, no staging access) and **forced** row-level
  security on every business table, `USING` + `WITH CHECK` on
  `current_setting('app.tenant_id', true)`, tenant set per transaction with
  `set_config('app.tenant_id', $1, true)`. `order_items` inherits tenancy
  through its order.
- Hyperdrive binding declared in `wrangler.jsonc` (query caching must stay
  off); local dev uses the binding's local connection string / `DATABASE_URL`
  from a git-ignored file, never the wrangler config.
- Tests: 7 passing — pagination walks every order exactly once, filters,
  cross-company refusal, summary totals agree across groupings,
  transactional rollback on bad lines, data matrix (every org × tool
  scoped), and the query check: real SQL passes, a planted bug with the
  `WHERE org_id` removed is caught.

## Pending — honest status (not done, not claimed)

- Hyperdrive config is **declared with a placeholder id, not provisioned**;
  migrations have not yet been applied to this step's Neon branch
  (`step-06`), so forced RLS is written and reviewed but not yet verified
  against live Neon, and the deployed Worker serves the in-memory demo
  dataset (stated in `whoami`/`/health`). Remaining: create the branch,
  apply 001–003 as owner, create the Hyperdrive config as
  `stockroom_connector` with caching off, bind its id, re-verify.
- Screenshots (`claude.png`, `chatgpt.png`): **pending** — not taken yet; they must show this step working in Claude and ChatGPT. I will not claim them until the files exist in this folder.
- Works in claude.ai / Claude Desktop and in ChatGPT (custom MCP server): **pending live client check** — the `/mcp` endpoint is verified by curl (initialize/tools/list/tools/call) but not yet connected inside either client.
- Git tag + push + submission form: **pending** — done by me in GitHub Desktop after review (tag name in the README checklist). No tag is claimed here.
- Reflection below is drafted for my review; I will adjust it into my own words before tagging.

## Reflection

What I learned: production data tools need three locks at once — tenant filter in every query, forced RLS in the database, and a least-privilege role — because any single one can be forgotten.
What was hard: making create_order truly all-or-nothing and pagination stable while new orders arrive; keyset cursors and validate-then-commit solved both.
What I will learn next on my own: provision Hyperdrive + the Neon branch, apply the RLS migration, and prove with a live query that a missing WHERE still cannot cross companies.
