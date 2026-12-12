# Cross-client test plan (step 18)

Same server, three hosts. Run every row in each client against
**production** (and staging first for a release). A row passes when the
model calls the expected tool and the answer matches.

Connect with: URL `https://learn-mcp-step-18.codewithhamza119.workers.dev/mcp`
and the demo key `demo-acme-admin` (Authorization: Bearer, or
`?api_key=demo-acme-admin` where the client's form has no header field).

| # | Prompt (no tool names) | Expected tool | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 1 | "Which server version and environment am I talking to?" | `get_server_info` | pending | pending | pending |
| 2 | "Save a note: called Ali at Karachi Foods, wants a price list on Friday." | `create_record` | pending | pending | pending |
| 3 | "Show me all our records." | `list_records` | pending | pending | pending |
| 4 | "Open that Karachi Foods record in full." | `get_record` | pending | pending | pending |
| 5 | "Who am I signed in as, and what can I do?" | `get_server_info` | pending | pending | pending |
| 6 | (reader key) "Save a note about today's visit." | refused 403, explained | pending | pending | pending |
| 7 | (globex key) "Open the Karachi Foods record." | not found, no leak | pending | pending | pending |

## Status — honest

- **Verified without a browser:** `/health` and MCP `tools/list` /
  `tools/call` over raw HTTP (curl) against the live staging and
  production URLs, plus the automated suite (`npm test`, 6 tests)
  covering environments, isolation and scopes. Evidence in NOTES.md.
- **Pending:** every row above in claude.ai, Claude Desktop and
  ChatGPT. These need the account holder signed in in a browser, which
  the build environment does not have. Nothing in this table is marked
  passed until a human runs it and screenshots it (`claude.png`,
  `chatgpt.png` — also pending).
- Client-support notes from the protocol side: the server is stateless
  Streamable HTTP (MCP SDK v2, `createMcpHandler`), answers JSON-RPC
  POSTs at `/mcp`, and accepts the key as a Bearer header or `?api_key=`
  for forms without a header field (ChatGPT's custom MCP form). No
  widgets/UI resources in this step, so text-only clients get the full
  answer. Whether each client's current UI accepts the connection is
  exactly what the pending rows will prove.
