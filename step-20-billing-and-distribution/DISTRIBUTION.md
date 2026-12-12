# DISTRIBUTION.md — Stockroom MCP Server

Directory listing checklist and submission materials for Claude and
ChatGPT. **Status: materials ready, NOT submitted yet** — submission is
Partner's decision, and the live checks below must pass first.

## Server facts (verified 12 Dec 2026)

- Capstone server: `https://learn-mcp-step-21.codewithhamza119.workers.dev/mcp`
- Step servers: `https://learn-mcp-step-NN.codewithhamza119.workers.dev/mcp` (NN = 10–15, 20)
- Transport: Streamable HTTP, JSON-RPC 2.0, stateless
- Auth: API key per company (`Authorization: Bearer <key>`); demo mode
  only until keys are set on the live workers — **set keys before listing**

## Directory checklist

- [x] Public HTTPS `/mcp` endpoint, `/health` responds
- [x] Tool names/descriptions clear, input schemas declared
- [x] Tenant isolation tested per step (cross-company refusal tests)
- [x] No secrets in repo (`.dev.vars.example` only)
- [x] Error messages actionable (limit, rate, approval states)
- [ ] API keys set on live workers, demo-header mode off
- [ ] Durable Object / Queue / Workflow bindings attached via `wrangler deploy`
- [ ] Stripe test-mode checkout verified end to end (step 20)
- [ ] Privacy policy + terms URLs published
- [ ] Support contact published (support ID only)
- [ ] Screenshots in Claude and ChatGPT (pending Partner live check)
- [ ] Demo video final voiceover (pending Partner voice sample)

## Submission materials (draft)

**Name:** Stockroom Inventory
**Tagline:** Run your stockroom by talking to it — inventory, orders,
drafts, imports, reports and billing for small distributors and retailers.
**Description:** Stockroom is a multi-tenant MCP server for small
distributors and retailers. Staff check stock, build draft orders, bulk
import orders from CSV, generate monthly sales reports with approval,
subscribe to order/threshold events, and manage their plan — all
company-scoped, with per-company skills/playbooks served over MCP.
**Categories:** Business, Productivity, Inventory
**Auth note for reviewers:** API key per company; a demo key can be
provided for review on request.

## Claude directory

- [ ] Submit via the Claude connectors directory form (not submitted)
- [ ] Confirm Skills/Tasks/Events extension behaviour in Claude (beta/partial)

## ChatGPT directory

- [ ] Submit as custom MCP server / app (not submitted)
- [ ] Confirm fallback tools cover surfaces ChatGPT does not support yet
