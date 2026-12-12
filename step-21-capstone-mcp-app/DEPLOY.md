# DEPLOY.md — environments, release checklist, rollback, CI

## Environments

| Env | Worker name | Data | How |
|---|---|---|---|
| Local dev | — | In-memory demo store | `npm run dev` (demo mode, no key) |
| Staging | `learn-mcp-step-21-staging` | Neon Postgres (shared with production — treat as real data) | `npm run deploy -- --env staging` |
| Production | `learn-mcp-step-21` | Neon Postgres (`DATABASE_URL` secret) | `npm run deploy -- --env production` |

Staging and production are separate Workers, so a staging deploy never
touches the graded production URL. The production env sets
`STOCKROOM_DEMO=false` (no demo fallback, even if keys are misconfigured).

## Release checklist (run in order)

- [ ] `npm run build` — widgets bundle + typecheck pass
- [ ] `npm test` — 89 tests pass
- [ ] `npm run evals` — 30/30 prompts pass
- [ ] `bash scripts/check-architecture.sh` — boundaries hold
- [ ] `git status` — no `.dev.vars`, no secrets, no `node_modules/` or
      `.wrangler/` staged (the check script already scans for these)
- [ ] Deploy to staging first: `npm run deploy -- --env staging`, then
      `curl https://learn-mcp-step-21-staging.<subdomain>.workers.dev/health`
- [ ] Smoke-test staging in the MCP Inspector (or a quick client):
      dashboard, low stock, adjust +1 / -1 on a test SKU
- [ ] Deploy to production: `npm run deploy -- --env production`
- [ ] Smoke-test production `/health` + one dashboard call
- [ ] If this deploy changes the schema: apply the new migration to Neon
      first (`psql "$DATABASE_URL" -f db/migrations/00N_*.sql`) — the
      app also applies idempotent DDL on first boot via `ensureSchema()`
- [ ] Record the release in NOTES.md (version + date + what changed)

## Rollback

- **Code:** `wrangler rollback` (reverts to the previous deployment), or
  re-deploy the previous git commit: `git checkout <sha> -- step-21-capstone-mcp-app && npm run deploy -- --env production`.
- **Data:** migrations only ever ADD columns/tables (`ADD COLUMN IF NOT
  EXISTS`); no migration deletes data, so a code rollback never needs a
  data rollback. If a bad import wrote wrong rows, re-import the correct
  CSV (upsert by SKU overwrites) or restore from the weekly
  `stockroom://inventory.csv` export.
- **Secrets:** rotating a key is `npx wrangler secret put STOCKROOM_API_KEYS`
  with the new map — old keys stop working immediately.

## CI (GitHub Actions — add to the repo when ready)

The repo has no workflow file yet (the bootcamp repo owns its root). To
add CI, create `.github/workflows/ci.yml` in the fork with:

```yaml
name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
        working-directory: step-21-capstone-mcp-app
      - run: npm run build
        working-directory: step-21-capstone-mcp-app
      - run: npm test
        working-directory: step-21-capstone-mcp-app
      - run: npm run evals
        working-directory: step-21-capstone-mcp-app
      - run: bash scripts/check-architecture.sh
        working-directory: step-21-capstone-mcp-app
```

No secrets are needed for CI: tests run against the in-memory store.
