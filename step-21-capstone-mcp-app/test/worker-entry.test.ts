// Worker entry tests — drive the real Worker fetch handler (src/index.ts)
// over Streamable HTTP with a real MCP client, exactly like Claude/ChatGPT
// would. Proves /health, the MCP handshake, the 26 tools, and that the
// first-boot ensureOrg wiring in the fetch path does not break the handshake
// (a database failure there is logged and the request still proceeds; the
// tool calls surface the database error). Live Neon connectivity is verified
// separately against staging, not here.
import { describe, expect, it, vi } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import worker from "../src/index.js";

// Vitest has no wrangler Text rule for .html, so stub the widget bundles.
vi.mock("../src/widgets/dist/dashboard.html", () => ({ default: "<html>dashboard</html>" }));
vi.mock("../src/widgets/dist/adjust-stock.html", () => ({ default: "<html>adjust</html>" }));
vi.mock("../src/widgets/dist/low-stock.html", () => ({ default: "<html>low</html>" }));
vi.mock("../src/widgets/dist/po-card.html", () => ({ default: "<html>po</html>" }));

const DEMO_ENV = { STOCKROOM_DEMO: "true" };
const NO_ENV = {};

function workerFetch(env: Record<string, string>): (url: string | URL, init?: RequestInit) => Promise<Response> {
  return (url, init) => worker.fetch(new Request(url, init), env);
}

async function connect(env: Record<string, string>): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL("https://worker/mcp"), {
    fetch: workerFetch(env),
  });
  const client = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

describe("worker entry", () => {
  it("health endpoint answers ok", async () => {
    const res = await worker.fetch(new Request("https://worker/health"), DEMO_ENV);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok?: boolean; service?: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe("stockroom-inventory");
  });

  it("unknown path is 404", async () => {
    const res = await worker.fetch(new Request("https://worker/nope"), DEMO_ENV);
    expect(res.status).toBe(404);
  });

  it("MCP handshake lists 26 tools in demo mode", async () => {
    const client = await connect(DEMO_ENV);
    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBe(26);
      for (const n of ["stockroom_greet", "list_products", "get_dashboard"]) {
        expect(tools.some((t) => t.name === n)).toBe(true);
      }
    } finally {
      await client.close();
    }
  });

  it("list_products works through the entry (ensureOrg path runs)", async () => {
    const client = await connect(DEMO_ENV);
    try {
      const res = await client.callTool({ name: "list_products", arguments: {} });
      expect(res.isError).not.toBe(true);
      const structured = res.structuredContent as { total?: number; products?: unknown[] };
      expect(structured.total).toBe(40);
      expect(structured.products?.length).toBe(40);
    } finally {
      await client.close();
    }
  });

  it("no key and no demo mode is 401", async () => {
    const res = await worker.fetch(
      new Request("https://worker/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1.0.0" } },
        }),
      }),
      NO_ENV,
    );
    expect(res.status).toBe(401);
  });
});
