# NOTES.md — Step 08: Search by Meaning with pgvector

**Live MCP URL:** https://learn-mcp-step-08.codewithhamza119.workers.dev/mcp
(deployed 12 Dec 2026 as Worker `learn-mcp-step-08`; `/health`, tools/list, a cited policy answer, an abstention, and `find_products` for "keeping vaccines cold" verified by curl.)

## What is actually built and live

- Migration `004_pgvector_policies.sql`: `vector` extension,
  `policy_documents` + `policy_passages` (`org_id`, document, line, text,
  `embedding vector(1024)`), embedding column on `products`, HNSW cosine
  indexes, company in every key, **forced RLS** on passages/documents with
  `app.tenant_id`, and the cite-or-abstain search query.
- Policies for two companies (discounts/returns/credit, numbered rules;
  Acme discount limit 10%, Globex 5%), one passage per rule.
- `search_sales_policy`: top-3 passages with document, line and similarity,
  or `abstained: true` with a do-not-guess instruction. Scoped to the
  caller's company before ranking.
- `find_products` by meaning; `add_policy_document` (admin only) splits,
  embeds and replaces the caller's company's document version.
- `evals/retrieval.json`: 12 questions (6 per company, 5 answerable + 1
  abstain each). `npm run eval:retrieval` exits non-zero on any regression.
- Workers AI binding (`AI`) declared in `wrangler.jsonc`; code embeds via
  `@cf/baai/bge-m3` when bound (`src/embed.ts`).

## Measured retrieval results (12 Dec 2026)

- Embedder for this measured run: **deterministic fallback** (hashed-token,
  1024 dims, synonym expansion) — the AI binding is not bound in the current
  deploy, so no bge-m3 numbers are claimed.
- Threshold chosen: **0.18** cosine similarity. Answerable questions scored
  0.308–0.714 for the expected passage; the two unanswerable questions
  peaked at 0.068 and 0.064 — a wide margin either side of 0.18.
- **found-in-top-three: 10/10. Abstentions: 2/2.** (`npm run eval:retrieval`)
- Tests: 6 passing, including tenant isolation (same question returns
  Acme's 10% to Acme and Globex's 5% to Globex, never cross-returned) and
  the full eval set.

## Pending — honest status (not done, not claimed)

- pgvector migration not yet applied to a Neon branch (`step-08`) and
  `npm run embed` has not loaded passages into Neon (it refuses with a clear
  message until `DATABASE_URL` + Workers AI credentials exist). The deployed
  Worker searches the in-memory passages with the deterministic fallback
  embedder and states `embeddingSource` in every answer. Remaining: apply
  migrations, bind `AI`, load with real bge-m3 embeddings, re-run the eval
  against pgvector and record those numbers here.
- Project defence (milestone step): **pending** — recorded in my own voice
  (it works, one tool end to end, one tenant-isolation decision, one change
  I made), link to be added here. Not recorded yet.
- Screenshots (`claude.png`, `chatgpt.png`): **pending** — not taken yet; they must show this step working in Claude and ChatGPT. I will not claim them until the files exist in this folder.
- Works in claude.ai / Claude Desktop and in ChatGPT (custom MCP server): **pending live client check** — the `/mcp` endpoint is verified by curl (initialize/tools/list/tools/call) but not yet connected inside either client.
- Git tag + push + submission form: **pending** — done by me in GitHub Desktop after review (tag name in the README checklist). No tag is claimed here.
- Reflection below is drafted for my review; I will adjust it into my own words before tagging.

## Reflection

What I learned: a search tool that can abstain is more trustworthy than one that always answers — the threshold and the retrieval question set are what make "cite or abstain" measurable instead of a slogan.
What was hard: choosing a threshold with evidence; the eval showed answerable and unanswerable questions far apart, which made 0.18 an easy, defensible line.
What I will learn next on my own: bind Workers AI, load real bge-m3 embeddings into pgvector on Neon, and compare the measured eval against the deterministic fallback.
