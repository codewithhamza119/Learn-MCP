https://learn-mcp-step-07.codewithhamza119.workers.dev/mcp

# NOTES.md — Step 07: Multi-Tenant MCP Servers and Databases

**Live MCP URL:** https://learn-mcp-step-07.codewithhamza119.workers.dev/mcp
(deployed 12 Dec 2026 as Worker `learn-mcp-step-07`; `/health`, tools/list and live `whoami` for both tiers — Acme shared, Globex enterprise — verified by curl. Update 13 Dec 2026: `SETTINGS_KV` is bound; Neon/Hyperdrive are still not provisioned — see Pending.)

## What is actually built and live

- `TENANCY.md`: isolation-model comparison (shared schema + RLS vs schema
  per tenant vs database per tenant) and the decision — shared + forced RLS
  for most companies, dedicated Neon database for the enterprise tier.
- Tenant module (`src/tenant.ts`): resolves `{orgId, userId, role, tier}`
  once per request from the verified identity, re-checks membership every
  request (removal/demotion bites on the next call), helpers `tenantKey()`
  (KV `org:<orgId>:settings`), `tenantObjectName()`/`userObjectName()`, and
  `TenantEnvelope` for queue/Workflow/task/event payloads with run-time
  membership re-check.
- Tenant router: shared tier → `HYPERDRIVE_SHARED` + RLS; enterprise tier →
  `HYPERDRIVE_ENTERPRISE` → its own Neon database, same migrations. Tools
  never know which tier served them; `whoami` reports the route honestly.
- Company tools: `list_my_companies`, `get_company_settings`,
  `update_company_settings` (admin only, KV-cached), `invite_member`,
  `remove_member` (admin only), `list_company_members`, plus tenant-routed
  `list_orders` / `get_order` / `get_sales_summary`. No switch-company tool;
  no tool accepts a company/tenant id as input.
- Cross-tenant suite (`test/tenancy/cross-tenant.test.mjs`, part of
  `npm test`): 9 tests passing in total — guessed order IDs both directions,
  guessed resource URI naming another company, KV/settings separation,
  WHERE-removed query caught by the guard, switching to a company you don't
  belong to, access after removal (including background envelope), invite
  rules, tier routing.

## Pending — honest status (not done, not claimed)

- The dedicated enterprise Neon database and both Hyperdrive configs are
  **declared with placeholder ids, not provisioned**; the deployed demo
  routes both tiers to the in-memory dataset (still org-scoped in code) and
  `whoami` says so. That part is unchanged and still a demo.
- Company settings are live in KV: `SETTINGS_KV` was bound on 13 Dec
  2026, so settings persist in Workers KV under `org:<orgId>:settings`
  across isolates (no longer just an in-memory cache).
- Per-company SSO (optional in the README) is pending the Better Auth
  sign-in from step 04.
- Screenshots (`claude.png`, `chatgpt.png`): **pending** — not taken yet; they must show this step working in Claude and ChatGPT. I will not claim them until the files exist in this folder.
- Works in claude.ai / Claude Desktop and in ChatGPT (custom MCP server): **pending live client check** — the `/mcp` endpoint is verified by curl (initialize/tools/list/tools/call) but not yet connected inside either client.
- Git tag + push + submission form: **pending** — done by me in GitHub Desktop after review (tag name in the README checklist). No tag is claimed here.

## Reflection

What I learned: multi-tenancy is a naming and routing discipline — tenant context resolved once, every key/object/envelope prefixed by company, and membership re-checked at run time, not just at sign-in.
What was hard: proving isolation instead of asserting it; the cross-tenant suite attacks the server the way a curious tenant would, from both tiers.
What I will learn next on my own: provision the shared and enterprise Hyperdrive configs with their Neon databases and re-run the same suite against live data.
