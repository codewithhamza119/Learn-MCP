# SECURITY.md — Stockroom Inventory (threat model)

## Threat model

| Threat | Fix | Test that proves it |
|---|---|---|
| One company reads/writes another company's data (cross-tenant leak — an auto-fail) | Org comes only from the validated API key (`resolveOrg` in `src/index.ts`); every store method takes `orgId` and filters by it; no tool/resource/prompt accepts an org or user ID | `test/tenant.test.ts` — 3 tests: invisible products, isolated stock changes, per-company suppliers/POs |
| Forged role (staff claims to be a manager) | Role comes from the key record in `STOCKROOM_API_KEYS`, never from a header or tool input; `needManager()` is checked inside each restricted tool | `test/extras.test.ts` — staff refused for add_product, create_purchase_order, receive PO, CSV import; staff CAN do daily ops |
| Stolen/weak key used without a key | With any key configured, demo mode is off and requests without a valid key get 401; keys live only in `wrangler secret` / `.dev.vars` (gitignored) | Manual: `curl /mcp` without a key → 401 |
| SQL injection through names, terms, notes, CSV | Neon driver parameterized queries (`sql\`...\`` with bound values); MemoryStore never builds queries; CSV values are data, never executed | `test/extras.test.ts` — supplier terms `'; DROP TABLE products; --` stored as data, catalog intact afterwards |
| Negative stock / double stock | `adjustStock` refuses a delta that takes stock below zero; `receivePurchaseOrder` refuses a second receive; both return recoverable `isError` results | `test/store.test.ts`, `test/tools.test.ts`, eval case: remove 999 USB-C cables |
| Bulk import overwrites the catalog by mistake | Two-call confirmation: dry-run preview first (default), apply only with `dry_run=false` + `confirm=true`; per-row errors reported, valid rows still import | `test/extras.test.ts` — preview writes nothing; apply creates/updates/skips bad rows |
| Oversold order silently released | Reservations from open/paid orders are never auto-released; oversell is flagged in text + structured output for a human to decide | Seed story: Nintendo Switch OLED 5 in stock / 8 reserved → OVERSOLD; cancelled order releases |
| Secret committed to the public fork | `.dev.vars.example` holds placeholders only; `.gitignore` excludes `.dev.vars`, `node_modules/`, `.wrangler/`, `dist/`; secret scan before every push | `git status` + `grep` check in DEPLOY.md release checklist |
| Abuse / runaway client | Per-company rate limit (120 req/min, 429 + Retry-After) | `test/readiness.test.ts` |
| Key in URL (ChatGPT cannot send a header) | Dedicated test key only, never the manager key, never logged, revoked after grading | `test/auth-query-param.test.ts` |
| Token/key in logs | Request log records only org, role, status and duration — no tokens, keys, payloads or connection strings | `src/index.ts` (read the log line) |

## Role matrix

| Action | staff | manager |
|---|---|---|
| Read: dashboard, products, search, low stock, history, reorder suggestions, CSV export, suppliers, POs, catalog resources | ✅ | ✅ |
| adjust_stock, move_stock, create_order, cancel_order | ✅ | ✅ |
| add_product, delete_product, add_supplier, delete_supplier, add_location | ❌ | ✅ |
| create_purchase_order, submit_purchase_order, receive_purchase_order, cancel_purchase_order | ❌ | ✅ |
| import_products_csv | ❌ | ✅ |

## What is NOT done yet (honest gaps)

- **Better Auth + D1 sign-in / SSO** (step 4) replaces API keys when real
  accounts exist; until then keys are long random strings, rotated by
  replacing the secret (old keys stop working immediately).
- **RLS policies** are written in the migration as defense-in-depth but
  are not enabled: queries run as the Neon owner role today. Enable them
  once a per-org database role exists.
- **pgvector search** is text search today; supplier terms are not
  embedded, so there is no embedding-injection surface to guard yet.
