Live MCP URL: https://learn-mcp-step-16.codewithhamza119.workers.dev/mcp

# Step 16 — Security Hardening: notes

Deployed 12 Dec 2026 to Cloudflare Workers (script `learn-mcp-step-16`,
deployment `d9cef15851ba46eda23c16b1abe5292b`, compatibility_date
2026-12-12). Verified live by curl: `/health` 200
(`"auth":"demo-keys"`), `tools/list` with a demo key returns the four
record tools, and `tools/list` without a key returns **401**.

## What I built

A tenant-scoped records server hardened layer by layer, with
`SECURITY.md` holding the threat model, each risk, its fix, and the test
that proves it:

- **Auth:** API key per user (Bearer header or `?api_key=`), bound to
  tenant + user + scopes, with audience (`learn-mcp-step-16` only) and
  optional expiry checked on every request; constant-time comparison;
  401 for missing/unknown/wrong-audience/expired keys.
- **Least privilege:** scopes per tool (`read`/`write`/`admin`); delete
  needs `admin`; 403 names the missing scope.
- **Tenant isolation:** tenant comes only from the verified key, never
  from tool input (no schema has a tenant/user field); another tenant's
  record id reads as "not found".
- **Destructive confirmation:** `delete_record` first returns a summary
  plus a sealed confirmation token (HMAC-SHA256 binding tenant, user,
  tool, record id, single-use nonce, 5-minute expiry) and deletes
  nothing; the second call must echo the token and type the record id.
  Tampered, expired, cross-tenant and replayed tokens are refused.
- **Injection guard:** imported text is stored verbatim, returned marked
  `untrusted` with an explicit warning, and no code path acts on
  instructions inside a record.
- **Limits + audit:** per-tenant rate limit (60/min), structured audit
  log (tenant, user, tool, result — never secrets or bodies), strict
  Zod validation on every input.

## Demo keys (public, grading only)

The live deploy runs `DEMO_MODE=true` with no `API_KEYS` secret, so
these well-known keys work: `demo-acme-admin` (org_acme, all scopes),
`demo-acme-reader` (read only), `demo-globex-admin` (org_globex),
`demo-wrong-audience` (refused), `demo-expired` (refused). Setting the
`API_KEYS` Worker secret disables them entirely. This is a deliberate
grading trade-off, documented in SECURITY.md — not a production posture.

## Tests

`npm test` — 15 tests, all passing, one per SECURITY.md row: valid/
missing/unknown/wrong-audience/expired keys, demo-key replacement by
`API_KEYS`, scope refusal, cross-tenant read/list/delete by guessed id,
injected instruction causing no write, two-call delete, tampered/
expired/cross-tenant/replayed confirmation refusal, rate limiting,
audit-log secret hygiene, worker 401s. `npm run typecheck` clean.

## Pending (not done, not claimed)

- **Native MCP elicitation** (`input_required` form confirmation) is not
  implemented; the sealed two-call fallback is what runs. Wiring native
  elicitation through the stateless handler is still to do.
- OAuth/Better Auth instead of API keys (audience/expiry/scope checks
  already mirror it); durable store instead of in-memory records;
  Durable Object rate limit/nonce set instead of per-isolate memory.
  All documented as honest limits in SECURITY.md.
- Works-in-claude.ai/Claude Desktop and ChatGPT checks, and the
  `claude.png` / `chatgpt.png` screenshots (refused request + injection
  test): **pending** — they need the account holder in a browser; no
  screenshots were faked.
- Git commit/tag `step-16-done` and form submission: handled by the
  repo owner, not done here.

## Reflection

I learned to think like the attacker first: the threat model decided the code, and every fix needed a test that would fail without it.
The hard part was the confirmation flow — sealing tenant, user, tool, arguments and expiry into one token so a replay or a cross-company retry is refused, not just unlikely.
Next I will learn testing and observability properly, so these guarantees stay proven on every change instead of only today.
