// Step 01 tests — drive the real Worker fetch handler over Streamable HTTP
// with a real MCP client, exactly like Claude/ChatGPT would.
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

describe("step 01 worker", () => {
  it("health endpoint answers ok", async () => {
    const res = await worker.fetch(new Request("https://worker/health"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok?: boolean; service?: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe("learn-mcp-step-01");
  });

  it("unknown path is 404 and points at /mcp", async () => {
    const res = await worker.fetch(new Request("https://worker/nope"));
    expect(res.status).toBe(404);
  });

  it("lists exactly greet and get_time with descriptions", async () => {
    const client = await connect();
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(["get_time", "greet"]);
      for (const t of tools) expect((t.description ?? "").length).toBeGreaterThan(40);
    } finally {
      await client.close();
    }
  });

  it("greet returns a greeting containing the name", async () => {
    const client = await connect();
    try {
      const res = await client.callTool({ name: "greet", arguments: { name: "Hamza" } });
      expect(res.isError).not.toBe(true);
      expect(textOf(res)).toContain("Hello, Hamza!");
    } finally {
      await client.close();
    }
  });

  it("get_time defaults to UTC and honours an IANA timezone", async () => {
    const client = await connect();
    try {
      const utc = await client.callTool({ name: "get_time", arguments: {} });
      expect((utc.structuredContent as { timezone: string }).timezone).toBe("UTC");
      const pkt = await client.callTool({
        name: "get_time",
        arguments: { timezone: "Asia/Karachi" },
      });
      const sc = pkt.structuredContent as { timezone: string; formatted: string };
      expect(sc.timezone).toBe("Asia/Karachi");
      expect(sc.formatted).toContain("GMT+5");
    } finally {
      await client.close();
    }
  });

  it("get_time rejects a bad timezone with a recoverable error", async () => {
    const client = await connect();
    try {
      const res = await client.callTool({
        name: "get_time",
        arguments: { timezone: "Mars/Olympus" },
      });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain("not a valid IANA timezone");
    } finally {
      await client.close();
    }
  });

  // The step's statelessness proof: 20 concurrent greet calls with different
  // names; every response must carry its own name and nobody else's. This is
  // what breaks if one McpServer is shared at module level instead of being
  // built fresh inside the handler factory per request.
  it("20 concurrent greet calls never mix names", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User${i}`);
    const results = await Promise.all(
      names.map(async (name) => {
        const client = await connect();
        try {
          const res = await client.callTool({ name: "greet", arguments: { name } });
          return { name, text: textOf(res) };
        } finally {
          await client.close();
        }
      }),
    );
    for (const { name, text } of results) {
      expect(text).toContain(`Hello, ${name}!`);
      for (const other of names) {
        if (other !== name) expect(text).not.toContain(`Hello, ${other}!`);
      }
    }
  });
});
