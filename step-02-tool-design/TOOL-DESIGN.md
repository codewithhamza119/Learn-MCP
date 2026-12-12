# Tool design: bad vs good (step 02)

`examples/bad-tool-design.ts` is a deliberately badly designed tool. It is
not imported or deployed; it exists to compare against the real notes
toolset in `src/index.ts`.

| Aspect | Bad (`do_thing`) | Good (`list_notes`, `get_note`, `create_note`, `delete_note`) |
| --- | --- | --- |
| Name | `do_thing` — no user words, tool search may never surface it | Names use the user's words ("notes"), one verb per tool |
| Description | Empty — the model must guess | Says when to use it, when not to, and what it returns |
| Input schema | One free-form `data` bag + untyped `mode` | Required fields, length limits, `kind` enum, per-field descriptions |
| Granularity | One tool does everything, chosen by a magic string | Four small tools; the model picks by intent, not by a mode flag |
| Output | Prose only ("Error") | `structuredContent` for the machine + short text summary for the human/model |
| Annotations | None — host cannot tell read from delete | `readOnlyHint` on reads, `destructiveHint` on `delete_note` |
| Errors | Opaque "Error" | Recoverable: what failed, the limit/value, and the next call to make (e.g. "Call list_notes…") |

Why the good version gets called correctly more often: the model chooses
tools from names, descriptions and schemas only — it never reads the code.
Every row above removes a guess. A vague name hides the tool from search;
a loose schema turns arguments into inventions; a missing annotation
forces the host to prompt (or not) blindly; an opaque error ends the
conversation instead of letting the model recover in one more call.

## Five prompts to test tool selection (no tool names in the prompt)

1. "Note down that I called Ali at Karachi Foods and he wants a price list on Friday."
2. "What notes do we have about Karachi Foods?"
3. "Show me my recent follow-up notes."
4. "Open the note about the Lahore depot visit." (after listing)
5. "Delete the note about the unpaid invoice." (model should confirm first)

Expected: 1 → `create_note`, 2–3 → `list_notes`, 4 → `get_note`,
5 → `list_notes` then `delete_note` after confirmation. If a tool is never
picked, change the words at the start of its name/description to the words
the user actually said. (Running these in Claude/ChatGPT is still pending —
see NOTES.md.)
