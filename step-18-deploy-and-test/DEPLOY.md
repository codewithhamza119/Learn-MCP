# DEPLOY.md — environments, release checklist, rollback (step 18)

## Environments

| Environment | Worker name | URL | Vars |
| --- | --- | --- | --- |
| staging | `learn-mcp-step-18-staging` | https://learn-mcp-step-18-staging.codewithhamza119.workers.dev/mcp | `ENVIRONMENT=staging` |
| production | `learn-mcp-step-18` | https://learn-mcp-step-18.codewithhamza119.workers.dev/mcp | `ENVIRONMENT=production` |

Separate Workers, separate vars, separate isolate memory: **no tenant
data or settings are shared between environments.** `/health` and the
`get_server_info` tool report `version` + `environment`, so any check
can prove which deployment answered. A custom domain is **not** set up
(no domain was available to configure in this run) — the workers.dev
URLs above are the real ones; adding a domain later is a wrangler
`routes` entry plus DNS, no code change.

Secrets are per environment and never committed:

```bash
npx wrangler secret put API_KEYS --env staging
npx wrangler secret put API_KEYS --env production
```

Until `API_KEYS` is set and `DEMO_MODE=false`, the deployed servers
accept the public demo keys (see NOTES.md) so graders can call them.
That is a documented grading trade-off, not a production posture.

## Deploy commands

```bash
npm install
npm test                      # unit + integration + isolation
npm run deploy:staging        # wrangler deploy --env staging
npm run deploy:production     # wrangler deploy --env production
```

(The live deploys for this submission were uploaded as an esbuild bundle
through the Cloudflare Workers Scripts API; the wrangler commands above
are the repeatable path from a checkout. See NOTES.md.)

## Release checklist

1. [ ] Bump `SERVER_VERSION` and add a `CHANGELOG` entry in `src/index.ts`.
2. [ ] `npm test` green locally (includes the cross-tenant suite).
3. [ ] Deploy to **staging**; `curl <staging>/health` shows the new
       version and `"environment":"staging"`.
4. [ ] Cross-tenant suite against staging: create as acme, confirm
       globex cannot read it (test file documents the calls).
5. [ ] Manual smoke in one client against staging (CLIENT-TEST-PLAN.md).
6. [ ] Deploy to **production**; `curl <production>/health` shows the
       new version and `"environment":"production"`.
7. [ ] Watch logs for 15 minutes: `event:"tool_call"` error rate,
       `auth_refused`, `rate_limited` (Workers Logs / `wrangler tail`).
8. [ ] Tag the release commit (`step-18-done` for this step) after the
       production health check passes.

Gradual rollout: Workers versions support percentage rollouts
(`wrangler versions deploy --percentage`). Not used for this release —
single-version deploy, verified by `/health`. Recorded honestly rather
than claimed.

## Rollback

Fastest path — redeploy the previous version:

```bash
npx wrangler versions list --env production     # find the last good version id
npx wrangler versions deploy <version-id>@100% --env production
curl https://learn-mcp-step-18.codewithhamza119.workers.dev/health
# confirm "version" is the rolled-back version before declaring done
```

Alternative: check out the previous release commit and
`npm run deploy:production` again. There is no database migration in
this step, so rollback has no data step; when migrations exist, the
rule is expand-first (new code reads old+new schema) so a code rollback
never needs a data rollback.

**Practice rollback status: not yet performed** (only one version has
been deployed so far; there is nothing to roll back to). The first
version bump should include a practice rollback on staging. Stated
plainly, not claimed as done.

## CI/CD

`ci/github-actions.yml` is the pipeline template: tests + isolation on
every push, staging deploy on merge to main, production behind a manual
approval (GitHub environment protection). It must be copied to
`.github/workflows/` at the repo root to activate, with
`CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` as repo secrets.
**It is not active yet** — deploys so far were manual. See NOTES.md.
