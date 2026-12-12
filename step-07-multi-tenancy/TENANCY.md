# TENANCY.md — isolation decision record (step 07)

## The three isolation models

| Model | How it works | Strengths | Weaknesses | Cost |
|---|---|---|---|---|
| Shared schema + row-level security | All companies in the same tables; every row carries `org_id`; forced RLS policies keyed on `app.tenant_id` set per transaction | One database to migrate/backup; cheap per tenant; RLS is a database-enforced second lock behind application `WHERE org_id` | A policy bug affects everyone; noisy neighbours; per-tenant restore is hard | Lowest |
| Schema per tenant | One Postgres schema per company in a shared database | Clearer separation; per-tenant dump possible | Migrations × N schemas; connection/search_path complexity; still shared blast radius | Medium |
| Database per tenant | Dedicated Neon database (own Hyperdrive config) per company | Strongest isolation; per-tenant backup/restore/region; enterprise compliance story | Most expensive; migration fan-out; more configs to operate | Highest |

## Decision

**Shared schema + forced RLS for most companies; a dedicated Neon database
for the enterprise tier.** This is the bootcamp default and matches
Stockroom's market: many small distributors who need low cost, plus a few
bigger prospects who will pay for a dedicated database and SSO.

- Tenant context `{orgId, userId, role, tier}` is resolved once per request
  in `src/tenant.ts` from the verified identity; membership is re-checked
  every request, so removal/demotion bites on the next call. No tool,
  resource or prompt accepts a company or user ID as input (the cross-tenant
  suite asserts this from the tool schemas), and there is no switch-company
  tool — the company is chosen at sign-in and fixed in the token.
- The tenant router (`routeTenant`) sends shared-tier companies through
  `HYPERDRIVE_SHARED` with RLS (`app.tenant_id` set transaction-locally,
  Hyperdrive query caching off) and enterprise companies through
  `HYPERDRIVE_ENTERPRISE` to their own Neon database. The same migrations
  (`db/migrations/001..003`) apply to both; tools never know which tier
  served them.
- Names are tenant-prefixed by construction: KV `org:<orgId>:settings`,
  Durable Objects `org:<orgId>:...` / `org:<orgId>:user:<userId>:...`, and
  every queue/Workflow/task/event payload travels in a `TenantEnvelope`
  `{orgId, userId, requestId, payload}` whose membership is re-checked at
  run time before any consequential action.
- Demo companies: Acme Traders (`org_acme`, shared tier) and Globex Retail
  (`org_globex`, enterprise tier).

## Test results

`test/tenancy/cross-tenant.test.mjs` (run: `npm test`) attacks the server
from both tiers: guessed order IDs, a guessed resource URI naming the other
company, KV/settings keys, a query with its `WHERE` clause removed (caught
by the query guard; RLS is the database-level lock behind it), switching to
a company the user does not belong to, and access after removal. Every
attempt must fail — see NOTES.md for the run recorded at submission time.

## Honest status

The dedicated enterprise Neon database and both Hyperdrive configs are
declared in `wrangler.jsonc` with placeholder ids and are **not yet
provisioned**; the deployed demo routes both tiers to the in-memory dataset
(still org-scoped in code) and reports that in `whoami`. Provisioning steps
are in NOTES.md. Per-company SSO (optional in the README) is likewise
pending the Better Auth sign-in from step 04.
