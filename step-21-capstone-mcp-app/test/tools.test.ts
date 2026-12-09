// Tool tests — drive the real MCP server over an in-memory transport
// with a real MCP client, exactly like Claude/ChatGPT would.
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { buildServer } from "../src/server.js";
import { MemoryStore, DEMO_ORG_ID, DEMO_ORG_NAME, type OrgContext } from "../src/store.js";

const ORG: OrgContext = { orgId: DEMO_ORG_ID, orgName: DEMO_ORG_NAME, role: "manager" };

async function connect(role: "staff" | "manager" = "manager", store = new MemoryStore()) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = buildServer({ ...ORG, role }, store, {
    dashboard: "<html>dashboard</html>",
    "adjust-stock": "<html>adjust</html>",
    "low-stock": "<html>low</html>",
    "po-card": "<html>po</html>",
  });
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
  await client.connect(clientTransport);
  return { client, store };
}

function textOf(result: unknown): string {
  const r = result as { content?: { type?: string; text?: string }[] };
  return (r.content ?? []).map((c) => c.text ?? "").join("\n");
}

function structured<T>(result: unknown): T {
  return (result as { structuredContent: T }).structuredContent;
}

describe("tools over MCP", () => {
  it("greets with the company name", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "stockroom_greet", arguments: {} });
    expect(textOf(res)).toContain("Acme Distributors");
  });

  it("lists tools including app tools with ui metadata", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["stockroom_greet", "list_products", "get_product", "lookup_by_barcode", "add_product", "adjust_stock", "move_stock", "get_low_stock", "search_products", "get_stock_history", "get_reorder_suggestions", "export_inventory_csv", "import_products_csv", "list_suppliers", "add_supplier", "create_purchase_order", "list_purchase_orders", "receive_purchase_order", "create_order", "cancel_order", "get_dashboard"]) {
      expect(names).toContain(n);
    }
    const dash = tools.find((t) => t.name === "get_dashboard")!;
    expect((dash._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri).toBe("ui://stockroom/dashboard.html");
  });

  it("list_products returns text + structured products", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "list_products", arguments: {} });
    expect(textOf(res)).toContain("SKU-TEA-001");
    const sc = structured<{ total: number; products: { sku: string }[] }>(res);
    expect(sc.total).toBe(8);
    const low = await client.callTool({ name: "list_products", arguments: { low_stock_only: true } });
    expect(structured<{ total: number }>(low).total).toBeLessThan(8);
  });

  it("adjust_stock refuses negative stock and reports it as an error result", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-SUG-004", delta: -13, reason: "sale" } });
    expect((res as { isError?: boolean }).isError).toBe(true);
    expect(textOf(res)).toMatch(/only 12 in stock/);
    const ok = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-SUG-004", delta: -2, reason: "sale" } });
    expect(structured<{ totalStock: number }>(ok).totalStock).toBe(10);
  });

  it("add_product rejects a duplicate SKU", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "add_product", arguments: { sku: "SKU-TEA-001", name: "x", category: "y", price: 1, min_quantity: 1 } });
    expect((res as { isError?: boolean }).isError).toBe(true);
  });

  it("purchase order flow: create -> receive -> second receive refused", async () => {
    const { client } = await connect();
    const sups = await client.callTool({ name: "list_suppliers", arguments: {} });
    const supplierId = structured<{ suppliers: { id: string }[] }>(sups).suppliers[0].id;
    const po = await client.callTool({ name: "create_purchase_order", arguments: { supplier_id: supplierId, items: [{ sku: "SKU-OIL-003", qty: 5, unit_price: 3.4 }] } });
    const poId = structured<{ id: string }>(po).id;
    const recv = await client.callTool({ name: "receive_purchase_order", arguments: { po_id: poId } });
    expect(structured<{ status: string }>(recv).status).toBe("received");
    const again = await client.callTool({ name: "receive_purchase_order", arguments: { po_id: poId } });
    expect((again as { isError?: boolean }).isError).toBe(true);
    expect(textOf(again)).toMatch(/already received/);
  });

  it("staff cannot receive a purchase order (manager-only)", async () => {
    const store = new MemoryStore();
    const { client: mgr } = await connect("manager", store);
    const sups = await mgr.callTool({ name: "list_suppliers", arguments: {} });
    const supplierId = structured<{ suppliers: { id: string }[] }>(sups).suppliers[0].id;
    const po = await mgr.callTool({ name: "create_purchase_order", arguments: { supplier_id: supplierId, items: [{ sku: "SKU-OIL-003", qty: 5, unit_price: 3.4 }] } });
    const poId = structured<{ id: string }>(po).id;
    const { client: staff } = await connect("staff", store);
    const recv = await staff.callTool({ name: "receive_purchase_order", arguments: { po_id: poId } });
    expect((recv as { isError?: boolean }).isError).toBe(true);
    expect(textOf(recv)).toMatch(/manager/);
  });

  it("get_low_stock returns lowest-first with reorder suggestions", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "get_low_stock", arguments: {} });
    const items = structured<{ items: { sku: string; suggestedReorder: number }[] }>(res).items;
    expect(items.length).toBeGreaterThan(0);
    expect(items[0].suggestedReorder).toBeGreaterThan(0);
  });

  it("search finds by name and SKU", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "search_products", arguments: { query: "tea" } });
    expect(structured<{ items: { sku: string }[] }>(res).items[0].sku).toBe("SKU-TEA-001");
  });

  it("resources and prompts are listed and readable", async () => {
    const { client } = await connect();
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri);
    expect(uris).toContain("stockroom://catalog");
    expect(uris).toContain("ui://stockroom/dashboard.html");
    const cat = await client.readResource({ uri: "stockroom://catalog" });
    const text = (cat.contents[0] as { text?: string }).text ?? "";
    expect(text).toContain("SKU-TEA-001");
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toContain("weekly-stock-check");
    const prompt = await client.getPrompt({ name: "weekly-stock-check" });
    expect(prompt.messages[0].content.type).toBe("text");
  });
});
