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
    for (const n of ["stockroom_greet", "list_products", "get_product", "lookup_by_barcode", "add_product", "delete_product", "adjust_stock", "move_stock", "list_locations", "add_location", "get_low_stock", "search_products", "get_stock_history", "get_reorder_suggestions", "export_inventory_csv", "import_products_csv", "list_suppliers", "add_supplier", "delete_supplier", "create_purchase_order", "list_purchase_orders", "receive_purchase_order", "cancel_purchase_order", "create_order", "cancel_order", "get_dashboard", "get_audit_log", "get_daily_briefing", "get_inventory_report", "get_supplier_performance", "submit_purchase_order"]) {
      expect(names).toContain(n);
    }
    const dash = tools.find((t) => t.name === "get_dashboard")!;
    expect((dash._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri).toBe("ui://stockroom/dashboard.html");
  });

  it("list_products returns text + structured products", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "list_products", arguments: {} });
    expect(textOf(res)).toContain("SKU-LAP-001");
    const sc = structured<{ total: number; products: { sku: string }[] }>(res);
    expect(sc.total).toBe(40);
    const low = await client.callTool({ name: "list_products", arguments: { low_stock_only: true } });
    expect(structured<{ total: number }>(low).total).toBeLessThan(40);
  });

  it("adjust_stock refuses negative stock and reports it as an error result", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-ACC-028", delta: -61, reason: "sale" } });
    expect((res as { isError?: boolean }).isError).toBe(true);
    expect(textOf(res)).toMatch(/only 60 in stock/);
    const ok = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-ACC-028", delta: -2, reason: "sale" } });
    expect(structured<{ totalStock: number }>(ok).totalStock).toBe(58);
  });

  it("add_product rejects a duplicate SKU", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "add_product", arguments: { sku: "SKU-LAP-001", name: "x", category: "y", price: 1, min_quantity: 1 } });
    expect((res as { isError?: boolean }).isError).toBe(true);
  });

  it("purchase order flow: create -> receive -> second receive refused", async () => {
    const { client } = await connect();
    const sups = await client.callTool({ name: "list_suppliers", arguments: {} });
    const supplierId = structured<{ suppliers: { id: string }[] }>(sups).suppliers[0].id;
    const po = await client.callTool({ name: "create_purchase_order", arguments: { supplier_id: supplierId, items: [{ sku: "SKU-AUD-023", qty: 5, unit_price: 280 }] } });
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
    const po = await mgr.callTool({ name: "create_purchase_order", arguments: { supplier_id: supplierId, items: [{ sku: "SKU-AUD-023", qty: 5, unit_price: 280 }] } });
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
    const res = await client.callTool({ name: "search_products", arguments: { query: "macbook" } });
    expect(structured<{ items: { sku: string }[] }>(res).items[0].sku).toBe("SKU-LAP-001");
  });

it("delete_product needs confirm, then deletes and cancels open orders reserving it", async () => {
    const { client } = await connect();
    const noConfirm = await client.callTool({ name: "delete_product", arguments: { sku: "SKU-GAM-040" } });
    expect((noConfirm as { isError?: boolean }).isError).toBe(true);
    expect(textOf(noConfirm)).toMatch(/confirm=true/);
    const stillThere = await client.callTool({ name: "get_product", arguments: { sku: "SKU-GAM-040" } });
    expect((stillThere as { isError?: boolean }).isError).toBeFalsy();
    const del = await client.callTool({ name: "delete_product", arguments: { sku: "SKU-GAM-040", confirm: true } });
    expect(structured<{ sku: string; cancelledOrders: number }>(del)).toMatchObject({ sku: "SKU-GAM-040", cancelledOrders: 1 });
    const gone = await client.callTool({ name: "get_product", arguments: { sku: "SKU-GAM-040" } });
    expect((gone as { isError?: boolean }).isError).toBe(true);
    const unknown = await client.callTool({ name: "delete_product", arguments: { sku: "SKU-NOPE-999", confirm: true } });
    expect((unknown as { isError?: boolean }).isError).toBe(true);
  });

  it("delete_product refuses a product on an open PO until the PO is cancelled", async () => {
    const { client } = await connect();
    const blocked = await client.callTool({ name: "delete_product", arguments: { sku: "SKU-AUD-025", confirm: true } });
    expect((blocked as { isError?: boolean }).isError).toBe(true);
    expect(textOf(blocked)).toMatch(/purchase order/);
    const cancelled = await client.callTool({ name: "cancel_purchase_order", arguments: { po_id: "po_1001" } });
    expect(structured<{ status: string }>(cancelled).status).toBe("cancelled");
    const again = await client.callTool({ name: "cancel_purchase_order", arguments: { po_id: "po_1001" } });
    expect((again as { isError?: boolean }).isError).toBe(true);
    expect(textOf(again)).toMatch(/already cancelled/);
    const recv = await client.callTool({ name: "receive_purchase_order", arguments: { po_id: "po_1001" } });
    expect((recv as { isError?: boolean }).isError).toBe(true);
    const del = await client.callTool({ name: "delete_product", arguments: { sku: "SKU-AUD-025", confirm: true } });
    expect(structured<{ sku: string }>(del).sku).toBe("SKU-AUD-025");
  });

  it("staff cannot delete products or cancel purchase orders", async () => {
    const { client } = await connect("staff");
    const del = await client.callTool({ name: "delete_product", arguments: { sku: "SKU-LAP-001", confirm: true } });
    expect((del as { isError?: boolean }).isError).toBe(true);
    expect(textOf(del)).toMatch(/manager/);
    const cancel = await client.callTool({ name: "cancel_purchase_order", arguments: { po_id: "po_1001" } });
    expect((cancel as { isError?: boolean }).isError).toBe(true);
    expect(textOf(cancel)).toMatch(/manager/);
  });

it("delete_supplier needs confirm, refuses referenced suppliers, deletes an unreferenced one", async () => {
    const { client } = await connect();
    const added = await client.callTool({ name: "add_supplier", arguments: { name: "Temp Supplier", contact: "t@example.com", terms: "Net 7" } });
    const tempId = structured<{ id: string }>(added).id;
    const noConfirm = await client.callTool({ name: "delete_supplier", arguments: { supplier_id: tempId } });
    expect((noConfirm as { isError?: boolean }).isError).toBe(true);
    expect(textOf(noConfirm)).toMatch(/confirm=true/);
    const del = await client.callTool({ name: "delete_supplier", arguments: { supplier_id: tempId, confirm: true } });
    expect(structured<{ name: string }>(del).name).toBe("Temp Supplier");
    const gone = await client.callTool({ name: "delete_supplier", arguments: { supplier_id: tempId, confirm: true } });
    expect((gone as { isError?: boolean }).isError).toBe(true);
    // A seed supplier is referenced by products — refused.
    const sups = await client.callTool({ name: "list_suppliers", arguments: {} });
    const firstId = structured<{ suppliers: { id: string }[] }>(sups).suppliers[0].id;
    const blocked = await client.callTool({ name: "delete_supplier", arguments: { supplier_id: firstId, confirm: true } });
    expect((blocked as { isError?: boolean }).isError).toBe(true);
    expect(textOf(blocked)).toMatch(/preferred supplier/);
  });

  it("staff cannot delete suppliers", async () => {
    const { client } = await connect("staff");
    const del = await client.callTool({ name: "delete_supplier", arguments: { supplier_id: "sup_nope", confirm: true } });
    expect((del as { isError?: boolean }).isError).toBe(true);
    expect(textOf(del)).toMatch(/manager/);
  });

it("list_locations shows the 4 seed locations; add_location adds one, duplicates refused, staff refused", async () => {
    const { client } = await connect();
    const list = await client.callTool({ name: "list_locations", arguments: {} });
    const names = structured<{ locations: { name: string }[] }>(list).locations.map((l) => l.name);
    expect(names).toEqual(["Main Warehouse", "Display Shelf A", "Display Shelf B", "Secure Cabinet"]);
    const added = await client.callTool({ name: "add_location", arguments: { name: "Repair Counter" } });
    expect(structured<{ name: string }>(added).name).toBe("Repair Counter");
    const dup = await client.callTool({ name: "add_location", arguments: { name: "Secure Cabinet" } });
    expect((dup as { isError?: boolean }).isError).toBe(true);
    expect(textOf(dup)).toMatch(/already exists/);
  });

  it("staff cannot add locations", async () => {
    const { client } = await connect("staff");
    const res = await client.callTool({ name: "add_location", arguments: { name: "Nope Shelf" } });
    expect((res as { isError?: boolean }).isError).toBe(true);
    expect(textOf(res)).toMatch(/manager/);
  });

  it("resources and prompts are listed and readable", async () => {
    const { client } = await connect();
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri);
    expect(uris).toContain("stockroom://catalog");
    expect(uris).toContain("ui://stockroom/dashboard.html");
    const cat = await client.readResource({ uri: "stockroom://catalog" });
    const text = (cat.contents[0] as { text?: string }).text ?? "";
    expect(text).toContain("SKU-LAP-001");
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toContain("weekly-stock-check");
    const prompt = await client.getPrompt({ name: "weekly-stock-check" });
    expect(prompt.messages[0].content.type).toBe("text");
  });
});
