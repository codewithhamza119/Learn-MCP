https://learn-mcp-step-04.codewithhamza119.workers.dev/mcp

# NOTES.md — Step 04: Authorization with Better Auth and D1

**Live MCP URL:** https://learn-mcp-step-04.codewithhamza119.workers.dev/mcp
(deployed 12 Dec 2026 as Worker `learn-mcp-step-04`, compatibility_date 2026-12-12; `/health` and `/mcp` tools/list + tools/call verified by curl. Update 13 Dec 2026: `NOTES_KV` is bound and notes persist in Workers KV; auth is still the demo identity — see Pending.)

## What is actually built and live

- Auth module (`src/auth.ts`): token → user → organization → role resolution,
  first sign-in creates a personal company (user becomes its admin),
  membership/role re-checked per request, admin-only `list_company_members`.
- Notes tools (`whoami`, `create_note`, `list_notes`, `get_note`,
  `update_note`, `delete_note`) scoped per user with keys
  `org:<orgId>:user:<userId>:note:<noteId>`; a guessed note id from another
  user or company is simply not found. No tool accepts org/user/role input.
- Protected-resource discovery (`/.well-known/oauth-protected-resource`) and
  401 + `WWW-Authenticate` when tokens are configured and missing/invalid.
- D1 schema/migration (`db/migrations/001_better_auth_d1.sql`): Better Auth
  core tables (`user`, `session`, `account`, `verification`) + organization
  plugin (`organization`, `member`, `invitation`) + `ssoProvider` for
  `@better-auth/sso`. `wrangler.jsonc` declares the D1 (`DB`) and KV
  (`NOTES_KV`) bindings; `NOTES_KV` is bound live (13 Dec 2026), so
  notes persist in Workers KV across isolates.
- Tests: 6 passing (`npm test`) — demo identity, first-sign-in personal org,
  token mode refusing demo headers, per-user note scoping, admin gate,
  401/discovery. Typecheck clean (`npm run typecheck`).

## Pending — honest status (not done, not claimed)

- **Real Better Auth OAuth sign-in is NOT live.** The D1 database could
  not be provisioned: the Cloudflare API token available for this deploy
  does not have D1 permission, so no D1 database was created and the
  `DB` binding id in `wrangler.jsonc` is still a placeholder. It still
  needs D1 provisioned, `BETTER_AUTH_SECRET` set as a Worker secret, an
  OAuth provider (or email/password) configured, and the Better Auth
  handler mounted. Until
  then identity comes from pre-issued bearer tokens (`AUTH_TOKENS` secret)
  through the single seam `verifyBearerToken()` in `src/auth.ts`, or — in the
  current demo deploy, with no tokens configured — a seeded demo identity so
  a grader can open `/mcp` without a key. Demo headers are ignored the
  moment `AUTH_TOKENS` is set (tested). SSO is likewise pending.
- Notes persistence is live: `NOTES_KV` was bound on 13 Dec 2026, so
  notes persist in Workers KV with the same per-user key shape and
  survive isolate restarts. (Identity is still the demo identity above —
  KV persistence does not make the auth real.)
- Project defence (milestone step): **pending** — recorded in my own voice
  (up to five minutes: it works, one tool end to end, one tenant-isolation
  decision, one change I made), link to be added here. Not recorded yet.
- Screenshots (`claude.png`, `chatgpt.png`): **pending** — not taken yet; they must show this step working in Claude and ChatGPT. I will not claim them until the files exist in this folder.
- Works in claude.ai / Claude Desktop and in ChatGPT (custom MCP server): **pending live client check** — the `/mcp` endpoint is verified by curl (initialize/tools/list/tools/call) but not yet connected inside either client.
- Git tag + push + submission form: **pending** — done by me in GitHub Desktop after review (tag name in the README checklist). No tag is claimed here.

## Reflection

What I learned: authorization is not a login screen — it is resolving who is calling, which company they belong to and what role they hold on every single request, and scoping every key by that identity.
What was hard: wiring real Better Auth + D1 sign-in inside the deadline; I built and tested everything downstream of sign-in and left the OAuth flow honestly pending instead of faking it.
What I will learn next on my own: finish the Better Auth handler with D1 and an OAuth provider, then connect the live server in Claude and ChatGPT and take the screenshots.
