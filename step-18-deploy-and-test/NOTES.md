Live MCP URL: https://learn-mcp-step-18.codewithhamza119.workers.dev/mcp
Staging MCP URL: https://learn-mcp-step-18-staging.codewithhamza119.workers.dev/mcp

# Step 18 — Deploy and Cross-Client Test: notes

Deployed 12 Dec 2026 to Cloudflare Workers, both environments:
production script `learn-mcp-step-18` (deployment
`24f25e5699154565911b6d1680753985`) and staging script
`learn-mcp-step-18-staging` (deployment `4f06fba3d6b743f6a9fe808bcd3a905b`),
compatibility_date 2026-12-12. Verified live by curl on both:
`/health` 200 reporting `"version":"1.0.0"` with
`"environment":"production"` / `"environment":"staging"` respectively,
`tools/list` returns the four tools, and live `get_server_info` calls
confirmed which environment answered.

## What I built

- **Environments:** staging and production as separate Workers with
  separate vars (`wrangler.jsonc` `env` blocks); no tenant data or
  settings shared between them. `/health` and `get_server_info` report
  version + environment so any check proves which deployment answered.
  No custom domain yet (none available to configure) — workers.dev URLs
  above are the real ones.
- **Release discipline:** `DEPLOY.md` — deploy commands, an 8-step
  release checklist (version bump + changelog, tests, staging first,
  cross-tenant check against staging, production, log watching, tag),
  rollback steps (`wrangler versions deploy <id>@100%` + health
  confirmation), and honest status: gradual rollout not used, practice
  rollback not yet performed (only one version exists so far).
- **Cross-client plan:** `CLIENT-TEST-PLAN.md` — seven prompts covering
  every tool plus scope refusal and cross-tenant refusal, with a
  pass/pending table per client (claude.ai, Claude Desktop, ChatGPT).
- **CI/CD template:** `ci/github-actions.yml` — tests on push, staging
  on merge to main, production behind a manual-approval environment.
  Not active until copied to `.github/workflows/` at the repo root with
  Cloudflare secrets; deploys so far were manual (bundle uploaded via
  the Workers Scripts API), and that is stated, not dressed up as CI.
- Server itself: tenant-scoped records with API-key auth and scopes
  (step 16 pattern), structured logs with traceId (step 17 pattern),
  rate limiting. Demo keys on the live deploys (`DEMO_MODE=true`):
  `demo-acme-admin`, `demo-acme-reader`, `demo-globex-admin`; setting
  the `API_KEYS` secret per environment disables them.

## Tests

`npm test` — 6 tests, all passing: health/version per environment,
changelog coverage, `get_server_info` environment proof, MCP
integration, cross-tenant isolation + scope refusal + 401, staging vs
production reporting. `npm run typecheck` clean.

## Pending (not done, not claimed)

- **Project defence video: pending.** This step is the defence
  milestone; the recording (up to five minutes: it works, one tool end
  to end, one tenant-isolation decision, one change I made) must be in
  my own voice, and its link added here. Not recorded yet — no link is
  claimed.
- Cross-client passes in claude.ai, Claude Desktop and ChatGPT, and
  the `claude.png` / `chatgpt.png` screenshots: **pending** — they need
  the account holder in a browser; no screenshots were faked.
- CI/CD activation at repo root; practice rollback on staging; custom
  domain.
- Git commit/tag `step-18-done` and form submission: handled by the
  repo owner, not done here.

## Reflection

I learned that deploying is a discipline, not a command: separate environments, a version the health endpoint can prove, and a checklist that puts staging and isolation checks before production.
The hard part was honesty about the gaps — CI templates and rollback steps are written and ready, but until they run for real they are plans, not proof.
Next I will record the defence in my own voice and run the cross-client plan in Claude and ChatGPT, then look at the generative-UI dashboard step.
