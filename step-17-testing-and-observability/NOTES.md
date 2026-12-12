Live MCP URL: https://learn-mcp-step-17.codewithhamza119.workers.dev/mcp

# Step 17 — Testing, Evals and Observability: notes

Deployed 12 Dec 2026 to Cloudflare Workers (script `learn-mcp-step-17`,
deployment `ee267f9ba2854369a5dcfe264edaf8a4`, compatibility_date
2026-12-12). Verified live by curl: `/health` 200, `tools/list` with a
demo key returns the five tools, a live `get_stats` call answered, and
`/metrics` returned its counters.

## What I built

- **Tests in three layers** (`npm test`, 13 tests, all passing, run
  against the deployed esbuild bundle): unit (redaction, structured
  logging, metrics, rate limiter, store isolation, validation, auth),
  integration (full MCP calls through the Worker fetch handler —
  tools/list, create/search/get/stats), and the cross-tenant isolation
  suite (globex cannot read/search/list acme's records; reader key
  refused writes; no key 401). `npm run typecheck` clean.
  Honest note: tests run in Node against the bundle, not in the Workers
  runtime via the Cloudflare Vitest plugin — the handler under test is
  the real one, but workerd-specific behaviour is not covered.
- **Evals:** `evals/eval-set.json` — 30 realistic prompts with expected
  tools, every tool covered. `npm run evals` validates the set offline
  (passes) and, with `ANTHROPIC_API_KEY`, runs a choice-only model eval
  writing `evals/results-automated.json`. **The automated model run has
  not been executed** (no API key in the build environment) and the
  manual pass in Claude/ChatGPT is **pending** — see `evals/README.md`.
  Neither is claimed as done.
- **Observability:** one structured JSON log line per tool call
  (traceId, tenant, user, tool, result, ms), `redact()` scrubbing
  secret-shaped fields before emission, `x-trace-id` in/out, per-tool
  metrics at `/metrics`, Workers observability enabled in
  `wrangler.jsonc`, and `OBSERVABILITY.md` saying where to look when
  something breaks (including the per-isolate limits).
- **Architecture:** `ARCHITECTURE.md` lists the module boundaries;
  `scripts/check-architecture.sh` enforces the searchable rules and is
  wired into the CI template. Deliberate-violation proof, run and then
  reverted on 12 Dec 2026:

  ```
  ARCHITECTURE VIOLATION [rule-4-logging-section-only] src/index.ts:527:console.log("debug from a tool");
  ARCHITECTURE CHECK FAILED
  ```

  After removing the violation the check passes again:
  `Architecture check passed: rules 1-6 hold in src/index.ts`.
- **CI:** `ci/github-actions.yml` template (typecheck, tests,
  architecture check, eval validation). It must be copied to
  `.github/workflows/` at the repo root to activate — **CI is not
  running yet**, so "tests pass in CI" is pending, not claimed.

Demo keys work on the live deploy (`DEMO_MODE=true`): `demo-acme-admin`,
`demo-acme-reader`, `demo-globex-admin`. Setting the `API_KEYS` secret
disables them.

## Pending (not done, not claimed)

- Automated eval run (needs Anthropic API key) and the manual eval pass
  in claude.ai/Claude Desktop + ChatGPT with first/final results.
- CI activation at repo root; cross-tenant suite in CI on every push.
- Works-in-Claude/ChatGPT checks and `claude.png` / `chatgpt.png`
  screenshots (passing CI, eval results, a trace): **pending** — they
  need the account holder in a browser; no screenshots were faked.
- Workers-runtime (Vitest plugin) test run; dashboard trace screenshot.
- Git commit/tag `step-17-done` and form submission: handled by the
  repo owner, not done here.

## Reflection

I learned that tests, evals and logs answer different questions: tests prove the code, evals prove the model picks the right tool, and structured logs prove what actually happened in production.
The hard part was making observability impossible to forget — routing every tool through one wrapper that times, logs and counts, and a check script that fails when a boundary is crossed.
Next I will learn deployment discipline: staging, release checklists and rollbacks, with these tests gating every release.
