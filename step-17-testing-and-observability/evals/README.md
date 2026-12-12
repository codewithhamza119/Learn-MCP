# Evals (step 17)

`eval-set.json` holds 30 realistic prompts from a sales manager/staff,
each with the tool the model should choose. No prompt names a tool.

## Automated run

`npm run evals` (`scripts/run-evals.mjs`):

- Always: offline validation — 30 prompts, every `expectedTool` is a real
  server tool, prompts unique, every tool covered. This validates the
  eval set; it does not measure the model.
- With `ANTHROPIC_API_KEY` set: choice-only eval — each prompt goes to
  the Claude API with the tool definitions, nothing is executed, and
  `results-automated.json` records chosen vs expected per prompt.

**Status at submission: the automated model run has NOT been executed**
(no Anthropic API key available in the build environment). The offline
validation passes. This is stated plainly rather than faked.

## Manual pass (pending)

Per the checklist's zero-cost alternative, the manual pass replaces the
automated run — but it has **not been done yet either**: it needs the
server connected in claude.ai (or Claude Desktop) and ChatGPT, which
requires the account holder in a browser. Record results here when done:

| Client | First pass (x/30) | Final (x/30) | Date | Notes |
| --- | --- | --- | --- | --- |
| claude.ai / Claude Desktop | pending | pending | — | |
| ChatGPT (custom MCP) | pending | pending | — | |

How to run it: connect the live `/mcp` URL (see NOTES.md) with the demo
key, paste each prompt from `eval-set.json` without naming tools, and
mark pass when the model calls the expected tool first. For any fail,
note which words in the tool name/description to change — then re-run
only the failures for the final column.
