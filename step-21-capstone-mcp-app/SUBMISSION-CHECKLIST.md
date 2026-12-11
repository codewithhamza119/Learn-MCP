# Submission checklist — Panaversity FDE Hackathon (learn-mcp step 21 capstone)

Verified 10 Dec 2026 (~02:50 PKT) by re-reading the repo docs (README,
SUBMITTING.md, RANKING.md, AGENTS.md, docs/fde-hackathon.md, all 22 step
READMEs' submission checklists) and checking each item against the built
app in `learn-mcp/step-21-capstone-mcp-app/` (synced from
`stockroom-mcp-app/`). Status: ✅ done, ⏳ needs Hamza, ❌ blocked.

## Hackathon / submission (SUBMITTING.md §8, docs/fde-hackathon.md)

- [x] ✅ Fork URL to submit: https://github.com/codewithhamza119/Learn-MCP
      (Hamza created this PUBLIC repo himself; it is NOT a GitHub fork of
      panaversity/learn-mcp — the form only asks for the fork URL, so this
      URL is what goes in the form.)
- [x] ✅ Last step completed: 21 (capstone). Steps 1–20 are NOT built as
      separate servers — the capstone is a new product; NOTES.md maps the
      concepts honestly instead of claiming steps 1–20 servers exist.
- [x] ✅ Submission form: https://forms.gle/u1m8F7UjDJxk3J9M6 (submit once;
      editable until Sun 13 Dec 2026, 11:59 PM PKT).
- [x] ✅ No pull request to panaversity/learn-mcp (never opened, never will be).
- [x] ✅ No secrets committed: `.dev.vars.example` has placeholders only;
      `.dev.vars` / `node_modules/` / `.wrangler/` / widget `dist/` gitignored;
      `scripts/check-architecture.sh` scans for secrets (passes).
- [x] ✅ Bootcamp-owned files untouched: root README.md, AGENTS.md,
      SUBMITTING.md, RANKING.md and every step's `README.md` unchanged
      (`git status` shows only `step-21-capstone-mcp-app/` untracked files).
- [ ] ⏳ Push the code to Learn-MCP — **BLOCKED, see below.**
- [ ] ⏳ Tag `step-21-done` on the pushed commit (Hamza in GitHub Desktop,
      or Muse after the push unblocks — the connector has no tag tool).
- [ ] ⏳ `claude.png` + `chatgpt.png` in the step folder (need live URL).
- [ ] ⏳ NOTES.md top: live `/mcp` URL (needs deploy).
- [ ] ⏳ Defence video ≤10 min, link in NOTES.md (Hamza records).
- [ ] ⏳ Demo video ≤3 min, link in NOTES.md (Hamza records).
- [ ] ⏳ Submit the form.

## ⛔ PUSH BLOCKER (10 Dec ~02:42 PKT)

`github push-files` to `codewithhamza119/Learn-MCP` failed at repository
initialization:

> `failed to create initial file: PUT .../contents/README.md: 403
> Resource not accessible by integration`

Read access works (API confirms the repo exists and is empty: `409 Git
Repository is empty`); WRITE access does not. The Muse GitHub App is not
installed/allowlisted on Learn-MCP. The same 403 blocked `fork_repository`
earlier. **Nothing was pushed; the repo is still empty; no partial state.**

**Hamza must do (2 minutes, in the browser):** open
https://github.com/apps/meta-muse-ai/installations/new → choose his
account → grant the Muse GitHub App access to the `Learn-MCP` repository
(or "All repositories") → tell Muse. Then Muse retries the push
(142 text files, manifest ready; 44 PNG assets in `assets/` cannot go
through the connector — they are binary — and must be added via the
GitHub web UI drag-drop or a `git push` from Hamza's own machine; README
images will be broken until then).

`gh` CLI is NOT logged in on this VM, and the connector rules forbid
starting a new `gh auth login` flow — so there is no other push route
until the App is allowlisted.

## Capstone checklist (step-21 README)

- [x] ✅ Tenant isolation: 2 sample companies in tests (org_a/org_b +
      demo org), cross-tenant suite 3/3 pass; no tool takes an org/user ID.
- [x] ✅ Every Core row implemented (see NOTES.md table): tools, auth+roles,
      tenant isolation, 3NF data, 4 widgets, security, tests+evals+logs,
      staging/production + release checklist, price.
- [x] ✅ At least two Extra rows, each justified in NOTES.md (need / why
      simpler is not enough / running cost): resources+prompts, skill,
      CSV import, + my own extras (analytics, audit log, barcode, reorder
      suggestions, advanced search). One line for EVERY extra left out.
- [x] ✅ NOTES.md has architecture, evaluation results, setup steps, demo
      script and price. Ends with the 3 reflection lines.
- [x] ✅ CLIENT.md has discovery notes, proposal, price, demo feedback
      (acceptance tests listed; live run pending deploy) and acceptance
      test results (local: 35/35 + 30/30).
- [x] ✅ Required reading: read all 4 pages for real ("Sell the work, not
      the software" + industries + starting a firm + numbers/risks) and
      NOTES.md has the paragraph (weekly reorder review, $29/review or
      $49/mo, small distributors/retailers).
- [ ] ⏳ Defence video (Hamza) + demo video (Hamza).
- [ ] ⏳ Tag `step-21-done` + push (blocked, see above).

## Grading rubric (SUBMITTING.md §9 — capstone /20, pass 14, ≥7 of first 10)

| Criterion | Points | Status |
|---|---|---|
| Works in Claude | 2 | ⏳ needs live URL + claude.png |
| Works in ChatGPT | 2 | ⏳ needs live URL + chatgpt.png |
| Builds what the step asks | 2 | ✅ Core + extras (live-verified locally) |
| Design and code quality | 1 | ✅ 21 tools, Zod schemas, annotations, arch check |
| Security + tenant isolation | 2 | ✅ SECURITY.md + cross-tenant suite, no secrets |
| NOTES.md | 1 | ✅ full NOTES.md + reflection |
| Core rows | 3 | ✅ all implemented |
| Extras justified + simple | 2 | ✅ justified in NOTES.md, $0 each |
| Evaluation results | 2 | ✅ 30/30 scripted eval; manual pass pending deploy |
| CLIENT.md acceptance tests | 1 | ✅ 13 tests listed; live run pending |
| Architecture + handover | 1 | ✅ ARCHITECTURE.md + DEPLOY.md + CLIENT.md |
| Demo video | 1 | ⏳ Hamza records |
| Defence (pass/fail gate) | — | ⏳ Hamza records |
| Auto-fail risks | — | ✅ none: no leak, no secret, server reachable locally, original code |

## Verification evidence (10 Dec 2026)

- `npm test`: **35/35 pass** (store 8, tools 10, tenant 3, extras 12, evals 2).
- `npm run evals`: **30/30 prompts pass** (tool + screen choice).
- `npm run build`: widgets bundle + `tsc --noEmit` clean.
- `bash scripts/check-architecture.sh`: 4/4 ok.
- Live `wrangler dev` + real MCP client (`scripts/live-check.mjs`):
  **24/24 checks pass** (health, 21 tools, dashboard analytics
  40 products / 441 units / $89,446.00, barcode, reorder $17,601.00,
  CSV export/import, history, overdraw refused, staff refused import).
- **Fresh-clone verification** (`~/tmp/fresh/learn-mcp`, clean `git clone`
  of the local repo + the step files as they will be pushed, following
  ONLY APP-README.md steps): `npm install` ✅, `npm run build` ✅,
  `npm test` 35/35 ✅, `npm run evals` ✅, arch check ✅,
  `wrangler dev` + live check 24/24 ✅. Zero errors on the second run.
  - First attempt failed with `ENOSPC` — cause found: the clone was in
    `/tmp`, a 512M tmpfs on this VM, and node_modules needs ~600 MB.
    Not a project defect. Fixed by cloning under `$HOME`; a
    troubleshooting note was added to APP-README.md.
  - Two real bugs found and fixed by the live check: (1) `wrangler.jsonc`
    `compatibility_date` was 2026-12-10 (PKT) but UTC was 2026-12-09 —
    wrangler rejects a future date; fixed to 2026-12-09. (2) Demo mode
    defaulted to role `staff`, so the demo could not do manager actions
    (CSV import refused) — fixed: demo defaults to manager, header
    `x-stockroom-role: staff` for the staff view; unit-tested.
  - Also fixed during verification: tool count 21 (not 22 — a miscount
    in docs), `nodejs_compat` flag removed (on by default since
    2026-08-04), arch-check script shell bug (pipeline outside the
    function), DEPLOY.md false-positive secret match (it quoted the
    grep pattern itself).

## What Hamza must do (in order)

1. **GitHub App allowlist** (unblocks the push):
   https://github.com/apps/meta-muse-ai/installations/new → grant access
   to `Learn-MCP` → tell Muse → Muse retries the push + verifies by
   read-back.
2. **Cloudflare**: free account → `npx wrangler login` → `npm run deploy`
   → note the live `/mcp` URL → write it at the top of NOTES.md.
3. **Neon**: free account → project → **pooled** connection string →
   `npx wrangler secret put DATABASE_URL` → re-deploy.
4. **API keys**: `npx wrangler secret put STOCKROOM_API_KEYS` with
   `{"<random-key>":"org_acme"}` (manager) and optionally a staff key
   `{"<key>":{"org":"org_acme","role":"staff"}}`.
5. **Screenshots**: connect live URL in Claude + ChatGPT, run the eval
   prompts in `test/eval-set.json`, save `claude.png` + `chatgpt.png`.
6. **Demo video** (≤3 min) + **defence video** (≤10 min), links in NOTES.md.
7. **Tag** `step-21-done` and **submit** at
   https://forms.gle/u1m8F7UjDJxk3J9M6 before Sun 13 Dec 2026, 11:59 PM PKT.

## Update — 11 Dec 2026 (real-world readiness pass, after the 10 Dec verification above)

The 10 Dec evidence above is that day's state and is left as-is. Since
then: tools **26 → 31** (audit log, daily briefing, inventory report,
supplier performance, PO draft submit), tests **74 → 89** (new
`test/readiness.test.ts`, 13 tests), widgets fixed so the dashboard card
actually shows data in ChatGPT (see NOTES.md release log). The live
dashboard figures are unchanged (40 products / 441 units / $89,446.00).
Deadline moved up by Hamza to **Fri 11 Dec 2026** (was Sun 13 Dec).
DO NOT SUBMIT — only Hamza says submit.
