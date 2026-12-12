// Step 03 tests — tools, resources and prompts over Streamable HTTP with a
// real MCP client, exactly like Claude/ChatGPT (or the MCP Inspector) would.
import { describe, expect, it } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import worker from "../src/index.js";

async function connect(): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL("https://worker/mcp"), {
    fetch: (url, init) => worker.fetch(new Request(url, init)),
  });
  const client = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

function textOf(result: unknown): string {
  const r = result as { content?: { type?: string; text?: string }[] };
  return (r.content ?? []).map((c) => c.text ?? "").join("\n");
}

describe("step 03 worker", () => {
  it("health endpoint answers ok", async () => {
    const res = await worker.fetch(new Request("https://worker/health"));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { service?: string }).service).toBe("learn-mcp-step-03");
  });

  it("lists the five notes tools", async () => {
    const client = await connect();
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "create_note",
        "delete_note",
        "get_note",
        "list_notes",
        "search_notes",
      ]);
    } finally {
      await client.close();
    }
  });

  it("resources/list enumerates seeded notes and the template is listed", async () => {
    const client = await connect();
    try {
      const { resources } = await client.listResources();
      const uris = resources.map((r) => r.uri);
      expect(uris).toContain("note://note-acme-q3-review");
      expect(uris.length).toBeGreaterThanOrEqual(4);
      const { resourceTemplates } = await client.listResourceTemplates();
      expect(resourceTemplates.map((t) => t.uriTemplate)).toContain("note://{id}");
    } finally {
      await client.close();
    }
  });

  it("resources/read returns the note text", async () => {
    const client = await connect();
    try {
      const res = await client.readResource({ uri: "note://note-acme-q3-review" });
      const text = res.contents.map((c) => ("text" in c ? c.text : "")).join("\n");
      expect(text).toContain("Acme Distributors");
      expect(text).toContain("renewed for another year");
    } finally {
      await client.close();
    }
  });

  it("reading a missing note resource fails", async () => {
    const client = await connect();
    try {
      await expect(client.readResource({ uri: "note://does-not-exist" })).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  it("create -> list resources -> read back -> delete, over MCP", async () => {
    const client = await connect();
    try {
      const created = await client.callTool({
        name: "create_note",
        arguments: { title: "Test note", body: "Created by the integration test.", tags: ["test"] },
      });
      const id = (created.structuredContent as { id: string }).id;
      const { resources } = await client.listResources();
      expect(resources.map((r) => r.uri)).toContain(`note://${id}`);
      const read = await client.readResource({ uri: `note://${id}` });
      expect(read.contents.map((c) => ("text" in c ? c.text : "")).join("\n")).toContain(
        "Created by the integration test.",
      );
      const deleted = await client.callTool({ name: "delete_note", arguments: { id } });
      expect(deleted.isError).not.toBe(true);
      const after = await client.listResources();
      expect(after.resources.map((r) => r.uri)).not.toContain(`note://${id}`);
    } finally {
      await client.close();
    }
  });

  it("search_notes finds notes by body word; list_notes filters by tag", async () => {
    const client = await connect();
    try {
      const hits = await client.callTool({ name: "search_notes", arguments: { query: "Lahore" } });
      expect(textOf(hits)).toContain("note-lahore-warehouse-visit");
      const tagged = await client.callTool({ name: "list_notes", arguments: { tag: "pricing" } });
      expect((tagged.structuredContent as { total: number }).total).toBe(1);
    } finally {
      await client.close();
    }
  });

  it("summarize_notes prompt is listed and fills its tag argument", async () => {
    const client = await connect();
    try {
      const { prompts } = await client.listPrompts();
      expect(prompts.map((p) => p.name)).toContain("summarize_notes");
      const withTag = await client.getPrompt({
        name: "summarize_notes",
        arguments: { tag: "acme" },
      });
      const text = withTag.messages
        .map((m) => (m.content.type === "text" ? m.content.text : ""))
        .join("\n");
      expect(text).toContain("tagged 'acme'");
      expect(text).toContain("list_notes");
      const noTag = await client.getPrompt({ name: "summarize_notes", arguments: {} });
      expect(noTag.messages.length).toBe(1);
    } finally {
      await client.close();
    }
  });
});
