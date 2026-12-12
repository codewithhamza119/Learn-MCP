// DELIBERATELY BAD tool design — for comparison only (step 02, prompt 6).
// This file is NOT imported by src/index.ts and is never deployed.
// See TOOL-DESIGN.md for why each choice below makes the model fail.

export const badTool = {
  // Vague name: no user words ("note"), so tool search may never surface it,
  // and the model cannot tell what it does from the name alone.
  name: "do_thing",
  // No description: the model has nothing to decide with.
  description: "",
  // Loose schema: one free-form bag. Every call is a guess — which fields?
  // what values? The model invents field names and the server rejects them,
  // or worse, silently ignores them.
  inputSchema: {
    type: "object",
    properties: {
      data: { type: "object" },
      mode: { type: "string" },
    },
  },
  // No annotations: the host cannot tell a read from a delete, so it either
  // prompts for everything (annoying) or nothing (dangerous).
  annotations: {},
  // Opaque errors and text-only results: the model cannot recover from
  // "Error" and cannot reliably extract the new note's id from prose.
  async handler(): Promise<{ content: { type: "text"; text: string }[] }> {
    return { content: [{ type: "text", text: "Error" }] };
  },
};
