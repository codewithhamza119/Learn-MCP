// Auth tests — Bearer header AND the `?api_key=` query parameter.
// The query parameter exists because ChatGPT's custom MCP form has no
// Bearer/API-key field (OAuth or no auth only). The key is the same one
// from STOCKROOM_API_KEYS, resolved to the same org/role; the header wins
// when both are sent. Keys here are test-only dummies, never real keys.
import { describe, expect, it, vi } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import worker from "../src/index.js";
import { resolveOrg } from "../src/server.js";

// Vitest has no wrangler Text rule for .html, so stub the widget bundles.
vi.mock("../src/widgets/dist/dashboard.html", () => ({ default: "<html>dashboard</html>" }));
vi.mock("../src/widgets/dist/adjust-stock.html", () => ({ default: "<html>adjust</html>" }));
vi.mock("../src/widgets/dist/low-stock.html", () => ({ default: "<html>low</html>" }));
vi.mock("../src/widgets/dist/po-card.html", () => ({ default: "<html>po</html>" }));

const KEYS_ENV = {
  STOCKROOM_API_KEYS: JSON.stringify({
    "test-mgr-key-001": "org_acme",
    "test-staff-key-001": { org: "org_acme", role: "staff" },
  }),
};

function req(url: string, headers?: Record<string, string>): Request {
  return new Request(url, headers ? { headers } : undefined);
}

describe("resolveOrg with ?api_key=", () => {
  it("query-param manager key resolves to org_acme manager", () => {
    const org = resolveOrg(req("https://worker/mcp?api_key=test-mgr-key-001"), KEYS_ENV);
    expect(org).toEqual({ orgId: "org_acme", orgName: "org_acme", role: "manager" });
  });

  it("query-param staff key resolves to org_acme staff", () => {
    const org = resolveOrg(req("https://worker/mcp?api_key=test-staff-key-001"), KEYS_ENV);
    expect(org).toEqual({ orgId: "org_acme", orgName: "org_acme", role: "staff" });
  });

  it("wrong query-param key is refused", () => {
    expect(resolveOrg(req("https://worker/mcp?api_key=nope"), KEYS_ENV)).toBeNull();
  });

  it("no key at all is refused", () => {
    expect(resolveOrg(req("https://worker/mcp"), KEYS_ENV)).toBeNull();
  });

  it("Bearer header still works", () => {
    const org = resolveOrg(req("https://worker/mcp", { authorization: "Bearer test-mgr-key-001" }), KEYS_ENV);
    expect(org).toEqual({ orgId: "org_acme", orgName: "org_acme", role: "manager" });
  });

  it("Bearer header wins when both are sent", () => {
    const org = resolveOrg(
      req("https://worker/mcp?api_key=test-mgr-key-001", { authorization: "Bearer test-staff-key-001" }),
      KEYS_ENV,
    );
    expect(org?.role).toBe("staff");
  });

  it("other parameter names are not accepted", () => {
    for (const name of ["key", "token", "apikey", "api-key"]) {
      expect(resolveOrg(req(`https://worker/mcp?${name}=test-mgr-key-001`), KEYS_ENV)).toBeNull();
    }
  });

  it("query-param key is not confused with a different org", () => {
    const org = resolveOrg(req("https://worker/mcp?api_key=test-mgr-key-001"), KEYS_ENV);
    expect(org?.orgId).toBe("org_acme");
  });
});

describe("worker entry with ?api_key=", () => {
  function workerFetch(env: Record<string, string>): (url: string | URL, init?: RequestInit) => Promise<Response> {
    return (url, init) => worker.fetch(new Request(url, init), env);
  }

  it("MCP handshake lists 26 tools with only the query-param key", async () => {
    const transport = new StreamableHTTPClientTransport(new URL("https://worker/mcp?api_key=test-mgr-key-001"), {
      fetch: workerFetch(KEYS_ENV),
    });
    const client = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBe(26);
      const dash = await client.callTool({ name: "get_dashboard", arguments: {} });
      expect(dash.isError).not.toBe(true);
      const d = dash.structuredContent as { totalProducts?: number };
      expect(d.totalProducts).toBe(40);
    } finally {
      await client.close();
    }
  });

  it("wrong query-param key is 401 at the entry", async () => {
    const res = await worker.fetch(
      new Request("https://worker/mcp?api_key=wrong-key", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1.0.0" } },
        }),
      }),
      KEYS_ENV,
    );
    expect(res.status).toBe(401);
  });
});
