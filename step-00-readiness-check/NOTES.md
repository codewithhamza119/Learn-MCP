# NOTES.md — Step 00 Readiness Check

Fork: https://github.com/codewithhamza119/Learn-MCP
Capstone live server: https://learn-mcp-step-21.codewithhamza119.workers.dev/mcp

Readiness: Git/GitHub, terminal, TypeScript reading, HTTP/JSON, SQL basics,
secrets handling and working with an AI coding assistant were all exercised
while building steps 01–21 in this fork. Node, npm, git and wrangler are
available in the build environment and every step's tests were run locally
before deploy. Secrets are kept out of git (`.dev.vars.example` files only).

## Reflection

- **What I learned:** a remote MCP server is mostly disciplined plumbing —
  schemas, auth, tenant scoping and tests matter more than clever tools.
- **What was hard and how I got past it:** keeping every step self-contained
  and live at its own URL; I solved it with one repeated Worker pattern and
  a health + tools/list check after every deploy.
- **What I will learn next on my own:** real sign-in with Better Auth and
  semantic search with pgvector on a live Neon branch.
