// Step 09 tests — app tools, ui:// resources and the widget callback path
// (create_order) over Streamable HTTP with a real MCP client.
import { describe, expect, it, vi } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// Vitest has no wrangler Text rule for .html, so stub the widget bundles.
// The real bundles are produced by `npm run build:widgets` and verified live
// after deploy (resources/read returns the full HTML).
vi.mock("../src/widgets/dist/orders-table.html", () => ({ default: "<html>orders-table</html>" }));
vi.mock("../src/widgets/dist/sales-chart.html", () => ({ default: "<html>sales-chart</html>" }));
vi.mock("../src/widgets/dist/order-form.html", () => ({ default: "<html>order-form</html>" }));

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

describe("step 09 worker", () => {
  it("health endpoint answers ok", async () => {
    const res = await worker.fetch(new Request("https://worker/health"));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { service?: string }).service).toBe("learn-mcp-step-09");
  });

  it("app tools carry _meta.ui.resourceUri pointing at their widget", async () => {
    const client = await connect();
    try {
      const { tools } = await client.listTools();
      const uriOf = (name: string) =>
        (tools.find((t) => t.name === name)?._meta as { ui?: { resourceUri?: string } } | undefined)
          ?.ui?.resourceUri;
      expect(uriOf("list_orders")).toBe("ui://stockroom/orders-table.html");
      expect(uriOf("get_sales_summary")).toBe("ui://stockroom/sales-chart.html");
      expect(uriOf("show_order_form")).toBe("ui://stockroom/order-form.html");
      expect(tools.map((t) => t.name)).toContain("create_order");
    } finally {
      await client.close();
    }
  });

  it("ui:// resources are listed and readable as HTML", async () => {
    const client = await connect();
    try {
      const { resources } = await client.listResources();
      const uris = resources.map((r) => r.uri);
      for (const uri of [
        "ui://stockroom/orders-table.html",
        "ui://stockroom/sales-chart.html",
        "ui://stockroom/order-form.html",
      ]) {
        expect(uris).toContain(uri);
        const res = await client.readResource({ uri });
        const html = res.contents.map((c) => ("text" in c ? c.text : "")).join("");
        expect(html).toContain("<html>");
        expect(res.contents[0].mimeType).toContain("text/html");
      }
    } finally {
      await client.close();
    }
  });

  it("list_orders returns text + structured rows, filterable by status", async () => {
    const client = await connect();
    try {
      const res = await client.callTool({ name: "list_orders", arguments: {} });
      const sc = res.structuredContent as { total: number; orders: { id: string }[] };
      expect(sc.total).toBeGreaterThanOrEqual(14);
      expect(textOf(res)).toContain("ORD-");
      const pending = await client.callTool({
        name: "list_orders",
        arguments: { status: "pending" },
      });
      const psc = pending.structuredContent as { orders: { status: string }[] };
      expect(psc.orders.length).toBeGreaterThanOrEqual(2);
      expect(psc.orders.every((o) => o.status === "pending")).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("get_sales_summary aggregates by month and by category on the server", async () => {
    const client = await connect();
    try {
      const byMonth = await client.callTool({ name: "get_sales_summary", arguments: {} });
      const sc = byMonth.structuredContent as {
        groupBy: string;
        series: { label: string; revenue: number }[];
        totalRevenue: number;
        orderCount: number;
      };
      expect(sc.groupBy).toBe("month");
      expect(sc.series.map((b) => b.label)).toContain("2026-11");
      const sum = sc.series.reduce((s, b) => s + b.revenue, 0);
      expect(Math.abs(sum - sc.totalRevenue)).toBeLessThan(0.01);
      const byCat = await client.callTool({
        name: "get_sales_summary",
        arguments: { group_by: "category" },
      });
      const csc = byCat.structuredContent as { series: { label: string }[] };
      expect(csc.series.map((b) => b.label)).toContain("Mobiles");
    } finally {
      await client.close();
    }
  });

  it("order form data + create_order callback path, with server-side checks", async () => {
    const client = await connect();
    try {
      const form = await client.callTool({
        name: "show_order_form",
        arguments: { sku: "SKU-MOB-002" },
      });
      const fsc = form.structuredContent as { products: unknown[]; preselectedSku: string };
      expect(fsc.products.length).toBe(8);
      expect(fsc.preselectedSku).toBe("SKU-MOB-002");

      const bad = await client.callTool({
        name: "create_order",
        arguments: { customer: "Test Co", sku: "SKU-NOPE", qty: 1 },
      });
      expect(bad.isError).toBe(true);
      expect(textOf(bad)).toContain("Unknown SKU");

      const created = await client.callTool({
        name: "create_order",
        arguments: { customer: "Test Co", sku: "SKU-GAM-007", qty: 10 },
      });
      expect(created.isError).not.toBe(true);
      const order = (created.structuredContent as { order: { id: string; total: number; status: string } }).order;
      expect(order.total).toBe(750);
      expect(order.status).toBe("pending");
      const listed = await client.callTool({ name: "list_orders", arguments: { status: "pending" } });
      expect(textOf(listed)).toContain(order.id);
    } finally {
      await client.close();
    }
  });
});
