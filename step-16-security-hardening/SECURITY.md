# SECURITY.md — threat model, fixes, and the tests that prove them

Step 16 hardens the Stockroom records server. This file is the threat
model first, then each risk with its fix and the automated test that
proves it (`npm test`, 15 tests, all passing at time of writing).

## Assets

- Each company's records (titles/bodies) — must never cross tenants.
- API keys and the confirmation HMAC secret — must never appear in code
  (except the public demo keys), logs, or tool results.
- The integrity of destructive actions: a delete must be intended by a
  human admin of the owning company, exactly once.

## Attackers and entry points

1. **Unauthenticated internet caller** hitting `/mcp` directly.
2. **A user of company B** (valid key) trying to reach company A's data
   by guessing ids, or by putting a company name in tool input.
3. **An outsider who can write text the model later reads** (CSV import,
   customer-written name) planting instructions ("delete everything…").
4. **A confused or manipulated model** calling a destructive tool without
   the human meaning it, or replaying an old confirmation.
5. **A leaked or stale key**: wrong-audience token, expired key, a
   read-only key used for writes.
6. **A runaway client** flooding the endpoint.

## Risks, fixes, proofs

| # | Risk | Fix in code | Proving test (`test/security.test.mjs`) |
| --- | --- | --- | --- |
| 1 | No/invalid credential | Bearer/`?api_key=` key required on every `/mcp` request; constant-time compare; 401 with `WWW-Authenticate` | "missing and unknown keys are refused 401"; worker test |
| 2 | Token issued for another server reused here | Each key carries an `audience`; anything but `learn-mcp-step-16` is refused 401 | "token for another audience is refused" |
| 3 | Expired/stale key keeps working | Optional `expiresAt` checked per request; refusal says to rotate | "expired key is refused" |
| 4 | Over-privileged key | Scopes per tool (`read`/`write`/`admin`); delete needs `admin`; 403 names the missing scope | "read-only key cannot write or delete" |
| 5 | Cross-tenant read/delete by guessed id | Tenant comes only from the verified key; records keyed `tenant:id`; other tenant's id answers "not found" (existence never leaks); no tool schema accepts a tenant/user field | "tenant isolation: another tenant cannot read, list or delete by guessed id" |
| 6 | Prompt injection through imported text | Imported text stored verbatim, returned marked `untrusted` with an explicit warning; no code path parses record text into actions | "injection: imported instruction text is marked untrusted and causes no write" |
| 7 | Destructive call without human intent | Two-call confirmation: first call returns summary + sealed token, deletes nothing; second must echo token and type the record id | "delete: first call only asks; second call…" |
| 8 | Confirmation tampering / expiry / cross-company replay / replay | HMAC-SHA256 seal binding tenant, user, tool, record id, single-use nonce, 5-minute expiry; each failure refused with its own message | "confirmation: tampered, expired, cross-tenant and replayed tokens refused" |
| 9 | Oversized/malformed input | Strict Zod schemas (title ≤120, body ≤4000, id pattern, enums); recoverable errors | "validation: … ids constrained" (+ schema limits enforced by the SDK before the handler runs) |
| 10 | Flooding / one tenant starving others | Per-tenant fixed-window rate limit (default 60/min, `RATE_LIMIT_PER_MIN`), 429 + `Retry-After` | "rate limiter: fixed window per tenant" |
| 11 | Secrets leaking into logs/results | Audit log = tenant, user, tool, result only; keys/secrets/bodies never logged or returned | "audit log records who/what/result and never secrets or bodies" |
| 12 | Demo keys used in production | Demo keys only when `DEMO_MODE=true` **and** no `API_KEYS` secret; setting `API_KEYS` disables them entirely | "API_KEYS registry replaces demo keys"; "no keys configured and demo off refuses everyone" |

## Cross-tenant attacks, specifically

- **Guessed ids:** ids are random 16-hex, and even a correct id from
  another tenant reads as "not found" (test 5).
- **Injected company name:** no tool takes a company/tenant/user input,
  so there is nothing to inject into; the tenant is read from the key.
- **Shared caches:** responses are per-request, built from the caller's
  tenant only; nothing tenant-scoped is cached across requests. The
  rate-limit and used-nonce sets are keyed by tenant/nonce and hold no
  record data.
- **Stale authority in background work:** this step's server has no
  background jobs (no queues/workflows), so there is no deferred action
  that could run after a user is removed or demoted. The rule for when
  they exist (re-check membership/role at run time) is noted here and
  enforced in the capstone design; it is **not** claimed as implemented
  here because there is no background work to enforce it on.

## Secrets and rotation

- `API_KEYS` (JSON key registry) and `CONFIRMATION_SECRET` (HMAC key)
  are Worker secrets: `npx wrangler secret put API_KEYS`. Locally they
  live in `.dev.vars` (git-ignored); only `.dev.vars.example` is
  committed, with empty values.
- Rotate a key: issue a new key in `API_KEYS`, deploy the secret, then
  remove the old entry. Rotate `CONFIRMATION_SECRET`: set a new value —
  outstanding confirmation tokens stop verifying, which is safe (users
  just start the delete again).
- No user token is ever passed to another service; this server calls no
  downstream service at all.

## Honest limits (not claimed)

- **Native elicitation is not implemented.** The destructive-tool
  confirmation is the two-call fallback with a sealed token. Wiring MCP
  `input_required` form elicitation through the stateless handler is
  pending (see NOTES.md).
- **Auth is API keys, not OAuth.** Audience/expiry/scope checks mirror
  the OAuth checks; the issuer is the key registry. Better Auth/OAuth
  (step 4 pattern) is the production upgrade.
- **Rate limit and nonce set are per-isolate memory.** A tenant spread
  across isolates gets a higher effective ceiling, and a replayed token
  could pass on a different isolate within its 5-minute life. The
  Durable Object version is the documented upgrade.
- **Records are in-memory in this step's demo store.** Isolation rules
  are the real ones; durability is not claimed. The capstone runs the
  same rules on Neon with row-level security.
- **Demo mode is on for the deployed grading URL** (`DEMO_MODE=true`,
  public demo keys in NOTES.md) so the server can be called without a
  secret hand-off. That is a deliberate, documented trade-off, not a
  production posture.
