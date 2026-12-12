// Step 19 tests — intent compositions, approved-section governance,
// forecast, skill resource, and the 20-prompt eval set's server side.
import { describe, expect, it, vi } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { readFileSync } from "node:fs";

vi.mock("../src/widgets/dist/dashboard.html", () => ({ default: "<html>sales-dashboard</html>" }));

import worker, { composeDashboard, forecastNextMonths, INTENTS, DashboardSchema } from "../src/index.js";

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

describe("step 19 worker", () => {
  it("health endpoint answers ok", async () => {
    const res = await worker.fetch(new Request("https://worker/health"));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { service?: string }).service).toBe("learn-mcp-step-19");
  });

  it("dashboard tools point at the dashboard widget", async () => {
    const client = await connect();
    try {
      const { tools } = await client.listTools();
      const uriOf = (name: string) =>
        (tools.find((t) => t.name === name)?._meta as { ui?: { resourceUri?: string } } | undefined)
          ?.ui?.resourceUri;
      for (const name of ["sales_dashboard", "get_sales_forecast", "top_customers"]) {
        expect(uriOf(name)).toBe("ui://stockroom/sales-dashboard.html");
      }
      expect(tools.map((t) => t.name)).toEqual(
        expect.arrayContaining(["get_sales_summary", "list_orders"]),
      );
      const { resources } = await client.listResources();
      expect(resources.map((r) => r.uri)).toContain("ui://stockroom/sales-dashboard.html");
      expect(resources.map((r) => r.uri)).toContain("skill://monthly-sales-review");
    } finally {
      await client.close();
    }
  });

  it("every intent composes a valid dashboard from approved sections only", () => {
    const approved = new Set(["kpis", "chart", "table", "report"]);
    for (const intent of INTENTS) {
      const d = composeDashboard(intent);
      expect(DashboardSchema.parse(d)).toEqual(d);
      expect(d.intent).toBe(intent);
      expect(d.sections.length).toBeGreaterThanOrEqual(3);
      for (const s of d.sections) expect(approved.has(s.type)).toBe(true);
    }
  });

  it("different intents produce different compositions", () => {
    const shapes = new Map<string, string>();
    for (const intent of INTENTS) {
      const d = composeDashboard(intent);
      shapes.set(intent, d.sections.map((s) => `${s.type}:${s.title}`).join("|"));
    }
    // The two screenshot intents must visibly differ.
    expect(shapes.get("last_quarter")).not.toBe(shapes.get("forecast"));
    expect(shapes.get("top_customers")).not.toBe(shapes.get("pending_orders"));
    expect(new Set(shapes.values()).size).toBe(INTENTS.length);
  });

  it("sales_dashboard over MCP returns text + structured dashboard per intent", async () => {
    const client = await connect();
    try {
      for (const intent of ["overview", "last_quarter", "forecast", "pending_orders"] as const) {
        const res = await client.callTool({ name: "sales_dashboard", arguments: { intent } });
        expect(res.isError).not.toBe(true);
        const d = (res.structuredContent as { dashboard: { intent: string; sections: unknown[] } }).dashboard;
        expect(d.intent).toBe(intent);
        expect(d.sections.length).toBeGreaterThanOrEqual(3);
        expect(textOf(res).length).toBeGreaterThan(50);
      }
      const bad = await client.callTool({
        name: "sales_dashboard",
        arguments: { intent: "raw_html_please" },
      });
      expect(bad.isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("forecast is a labelled trend estimate over future months", async () => {
    const { forecast, history } = forecastNextMonths(3);
    expect(history.length).toBeGreaterThanOrEqual(3);
    expect(forecast.length).toBe(3);
    for (const f of forecast) {
      expect(f.label).toMatch(/^\d{4}-\d{2}$/);
      expect(f.revenue).toBeGreaterThanOrEqual(0);
    }
    const client = await connect();
    try {
      const res = await client.callTool({ name: "get_sales_forecast", arguments: {} });
      expect(textOf(res)).toContain("estimate");
    } finally {
      await client.close();
    }
  });

  it("top_customers ranks by revenue; data tools agree with the dashboard", async () => {
    const client = await connect();
    try {
      const res = await client.callTool({ name: "top_customers", arguments: { limit: 3 } });
      const customers = (res.structuredContent as { customers: { label: string; revenue: number }[] }).customers;
      expect(customers.length).toBe(3);
      expect(customers[0].revenue).toBeGreaterThanOrEqual(customers[1].revenue);
      const summary = await client.callTool({ name: "get_sales_summary", arguments: {} });
      const total = (summary.structuredContent as { totalRevenue: number }).totalRevenue;
      expect(total).toBeGreaterThan(200000);
      const pending = await client.callTool({ name: "list_orders", arguments: { status: "pending" } });
      expect((pending.structuredContent as { total: number }).total).toBeGreaterThanOrEqual(3);
    } finally {
      await client.close();
    }
  });

  it("monthly-sales-review skill resource names the intents to call", async () => {
    const client = await connect();
    try {
      const res = await client.readResource({ uri: "skill://monthly-sales-review" });
      const text = res.contents.map((c) => ("text" in c ? c.text : "")).join("\n");
      expect(text).toContain("sales_dashboard");
      expect(text).toContain("last_quarter");
      expect(text).toContain("get_sales_forecast");
    } finally {
      await client.close();
    }
  });

  it("eval set: 20 prompts, each mapping to a real tool and intent", () => {
    const evalSet = JSON.parse(
      readFileSync(new URL("../eval/prompts.json", import.meta.url), "utf8"),
    ) as { prompts: { prompt: string; expectedTool: string; expectedIntent: string }[] };
    expect(evalSet.prompts.length).toBe(20);
    const tools = new Set(["sales_dashboard", "get_sales_forecast", "top_customers"]);
    for (const p of evalSet.prompts) {
      expect(p.prompt.length).toBeGreaterThan(5);
      expect(tools.has(p.expectedTool)).toBe(true);
      expect(INTENTS).toContain(p.expectedIntent);
      // Server side of the eval: the expected intent really composes.
      expect(composeDashboard(p.expectedIntent as (typeof INTENTS)[number]).intent).toBe(
        p.expectedIntent,
      );
    }
  });
});
