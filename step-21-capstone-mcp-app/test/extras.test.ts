// Extras tests — barcodes, advanced search, analytics, history, reorder
// suggestions, CSV import/export, and the staff/manager role matrix.
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { buildServer, resolveOrg } from "../src/server.js";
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

function isErr(result: unknown): boolean {
  return (result as { isError?: boolean }).isError === true;
}

describe("barcodes", () => {
  it("seed products have barcodes; lookup works by barcode and via get_product", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "lookup_by_barcode", arguments: { barcode: "8901234567101" } });
    expect(structured<{ sku: string }>(res).sku).toBe("SKU-LAP-001");
    const viaGet = await client.callTool({ name: "get_product", arguments: { sku: "8901234567102" } });
    expect(structured<{ barcode: string }>(viaGet).barcode).toBe("8901234567102");
    const unknown = await client.callTool({ name: "lookup_by_barcode", arguments: { barcode: "0000000000000" } });
    expect(isErr(unknown)).toBe(true);
  });

  it("duplicate barcodes are refused", async () => {
    const store = new MemoryStore();
    await expect(store.addProduct(DEMO_ORG_ID, {
      sku: "SKU-DUP-001", name: "x", category: "y", description: "", price: 1,
      minQuantity: 1, unit: "unit", barcode: "8901234567101",
    })).rejects.toThrow(/already used/);
  });
});

describe("advanced search and filters", () => {
  it("sorts by price, stock and value; filters by price range and in-stock", async () => {
    const { client } = await connect();
    const byPrice = await client.callTool({ name: "list_products", arguments: { sort_by: "price" } });
    const cheapest = structured<{ products: { sku: string; price: number }[] }>(byPrice).products;
    expect(cheapest[0].sku).toBe("SKU-ACC-028"); // $12.00 is cheapest
    const byValue = await client.callTool({ name: "list_products", arguments: { sort_by: "value" } });
    expect(structured<{ products: { sku: string }[] }>(byValue).products[0].sku).toBe("SKU-LAP-003"); // 5 x $1,299.00
    const range = await client.callTool({ name: "list_products", arguments: { min_price: 60, max_price: 80 } });
    expect(structured<{ total: number }>(range).total).toBe(2); // DualSense $69, Q30 $79
    const inStock = await client.callTool({ name: "list_products", arguments: { in_stock_only: true } });
    expect(structured<{ total: number }>(inStock).total).toBe(38); // Redmi + Amazfit (0) excluded
  });
});

describe("dashboard analytics", () => {
  it("value by category sums to total; top product and top category are right", async () => {
    const store = new MemoryStore();
    const d = await store.getDashboard(DEMO_ORG_ID);
    const catSum = d.valueByCategory.reduce((n, c) => n + c.value, 0);
    expect(Math.abs(catSum - d.totalStockValue)).toBeLessThan(0.01);
    expect(d.totalStockValue).toBeCloseTo(89446, 1);
    expect(d.valueByCategory[0].category).toBe("Laptops");
    expect(d.topByValue[0].sku).toBe("SKU-LAP-003");
    expect(d.recentMovements).toEqual([]);
  });
});

describe("stock history (audit log)", () => {
  it("records adjustments and filters by SKU", async () => {
    const { client } = await connect();
    await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-LAP-001", delta: -5, reason: "sale" } });
    await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-LAP-001", delta: 10, reason: "purchase" } });
    const hist = await client.callTool({ name: "get_stock_history", arguments: { sku: "SKU-LAP-001" } });
    const moves = structured<{ movements: { delta: number; reason: string }[] }>(hist).movements;
    expect(moves[0]).toMatchObject({ delta: 10, reason: "purchase" });
    expect(moves[1]).toMatchObject({ delta: -5, reason: "sale" });
    const other = await client.callTool({ name: "get_stock_history", arguments: { sku: "SKU-LAP-004" } });
    expect(structured<{ movements: unknown[] }>(other).movements).toEqual([]);
  });
});

describe("reorder suggestions", () => {
  it("groups low stock by supplier and excludes items already on an open PO", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "get_reorder_suggestions", arguments: {} });
    const sc = structured<{ suppliers: { supplierName: string; items: { sku: string; suggestedQty: number }[]; totalCost: number }[]; grandTotal: number }>(res);
    // Seed PO po_1001 already orders the Q30, so it must NOT be suggested.
    const allSkus = sc.suppliers.flatMap((g) => g.items.map((i) => i.sku));
    expect(allSkus).not.toContain("SKU-AUD-025");
    expect(allSkus).toContain("SKU-PHN-011");
    expect(allSkus).toContain("SKU-WCH-019");
    const redmi = sc.suppliers.flatMap((g) => g.items).find((i) => i.sku === "SKU-PHN-011")!;
    expect(redmi.suggestedQty).toBe(10); // min 5 x 2 - stock 0
    expect(sc.suppliers.length).toBe(3); // MobileLink, TechZone, AccessPro
    expect(sc.grandTotal).toBeCloseTo(17601, 1);
  });
});

describe("CSV export and import", () => {
  const CSV = [
    "sku,name,category,price,min_quantity,unit,initial_stock,barcode,supplier_id,description",
    "SKU-NEW-001,Test USB-C Hub,Accessories,24.99,5,unit,25,8901234567199,,7-in-1 hub with HDMI and 100W pass-through",
    "SKU-LAP-001,MacBook Air M4 13-inch 16GB/256GB,Laptops,1099.00,3,unit,,8901234567101,,\"Apple M4 chip, 16GB unified memory, 256GB SSD\"",
    "BADROW,,,,,,,,",
  ].join("\n");

  it("exports inventory as CSV with header + 40 rows", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "export_inventory_csv", arguments: {} });
    const sc = structured<{ count: number; csv: string }>(res);
    expect(sc.count).toBe(40);
    expect(sc.csv.split("\n")[0]).toBe("sku,barcode,name,category,price,min_quantity,unit,total_stock,reserved,available,supplier_id");
    expect(sc.csv).toContain("SKU-LAP-001");
    const resource = await client.readResource({ uri: "stockroom://inventory.csv" });
    expect((resource.contents[0] as { text?: string }).text).toContain("SKU-LAP-001");
  });

  it("dry-run previews without writing; confirm applies creates + updates + skips bad rows", async () => {
    const { client } = await connect();
    const preview = await client.callTool({ name: "import_products_csv", arguments: { csv: CSV } });
    const pv = structured<{ mode: string; created: number; updated: number; failed: number }>(preview);
    expect(pv.mode).toMatch(/PREVIEW/);
    expect(pv.created).toBe(1);
    expect(pv.updated).toBe(1);
    expect(pv.failed).toBe(1);
    // Nothing was written by the preview.
    const before = await client.callTool({ name: "get_product", arguments: { sku: "SKU-NEW-001" } });
    expect(isErr(before)).toBe(true);
    const macBefore = await client.callTool({ name: "get_product", arguments: { sku: "SKU-LAP-001" } });
    expect(structured<{ price: number }>(macBefore).price).toBe(999);

    const applied = await client.callTool({ name: "import_products_csv", arguments: { csv: CSV, dry_run: false, confirm: true } });
    const ap = structured<{ mode: string; created: number; updated: number; failed: number }>(applied);
    expect(ap.mode).toBe("APPLIED");
    expect(ap.created).toBe(1);
    expect(ap.updated).toBe(1);
    expect(ap.failed).toBe(1);
    const created = await client.callTool({ name: "get_product", arguments: { sku: "SKU-NEW-001" } });
    expect(structured<{ totalStock: number }>(created).totalStock).toBe(25);
    // The description column landed: search matches a description-only word.
    const byDesc = await client.callTool({ name: "search_products", arguments: { query: "HDMI" } });
    expect(structured<{ items: { sku: string }[] }>(byDesc).items[0].sku).toBe("SKU-NEW-001");
    const macAfter = await client.callTool({ name: "get_product", arguments: { sku: "SKU-LAP-001" } });
    expect(structured<{ price: number }>(macAfter).price).toBe(1099);
    // Without confirm, dry_run=false still does not write.
    const noConfirm = await client.callTool({ name: "import_products_csv", arguments: { csv: CSV, dry_run: false } });
    expect(structured<{ mode: string }>(noConfirm).mode).toMatch(/PREVIEW/);
  });

  it("staff cannot import CSV", async () => {
    const { client } = await connect("staff");
    const res = await client.callTool({ name: "import_products_csv", arguments: { csv: CSV } });
    expect(isErr(res)).toBe(true);
    expect(textOf(res)).toMatch(/manager/);
  });
});

describe("roles", () => {
  it("staff cannot add products or create purchase orders; staff CAN do daily ops", async () => {
    const { client, store } = await connect("staff");
    const add = await client.callTool({ name: "add_product", arguments: { sku: "SKU-X-001", name: "x", category: "y", price: 1, min_quantity: 1 } });
    expect(isErr(add)).toBe(true);
    expect(textOf(add)).toMatch(/manager/);
    const sups = await store.listSuppliers(DEMO_ORG_ID);
    const po = await client.callTool({ name: "create_purchase_order", arguments: { supplier_id: sups[0].id, items: [{ sku: "SKU-AUD-023", qty: 1, unit_price: 1 }] } });
    expect(isErr(po)).toBe(true);
    expect(textOf(po)).toMatch(/manager/);
    // Daily ops are fine for staff.
    const adj = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-LAP-001", delta: -1, reason: "sale" } });
    expect(isErr(adj)).toBe(false);
    const order = await client.callTool({ name: "create_order", arguments: { sku: "SKU-LAP-001", qty: 1 } });
    expect(isErr(order)).toBe(false);
  });

  it("resolveOrg maps key -> {org, role} and string keys to manager", () => {
    const env = { STOCKROOM_API_KEYS: JSON.stringify({ "mgr-key": "org_acme", "staff-key": { org: "org_acme", role: "staff" } }) };
    const mkReq = (key: string, extra: Record<string, string> = {}) => ({ headers: new Headers({ authorization: `Bearer ${key}`, ...extra }) }) as unknown as Request;
    expect(resolveOrg(mkReq("mgr-key"), env)?.role).toBe("manager");
    expect(resolveOrg(mkReq("staff-key"), env)?.role).toBe("staff");
    expect(resolveOrg(mkReq("nope"), env)).toBeNull();
    expect(resolveOrg(mkReq("any"), { STOCKROOM_DEMO: "true" })?.orgId).toBe(DEMO_ORG_ID);
    // Demo mode defaults to manager (the demo user is the company owner);
    // header x-stockroom-role: staff switches to the staff view.
    expect(resolveOrg(mkReq("any"), { STOCKROOM_DEMO: "true" })?.role).toBe("manager");
    expect(resolveOrg(mkReq("any", { "x-stockroom-role": "staff" }), { STOCKROOM_DEMO: "true" })?.role).toBe("staff");
    // With keys configured, demo mode is off even with the header.
    expect(resolveOrg(mkReq("any", { "x-stockroom-role": "staff" }), env)).toBeNull();
  });
});

describe("injection safety", () => {
  it("SQL-looking text in supplier terms is stored as data, never executed", async () => {
    const { client } = await connect();
    const evil = "Net 30'; DROP TABLE products; --";
    const added = await client.callTool({ name: "add_supplier", arguments: { name: "Evil Terms Co", contact: "x@example.com", terms: evil } });
    expect(isErr(added)).toBe(false);
    const list = await client.callTool({ name: "list_suppliers", arguments: {} });
    expect(textOf(list)).toContain(evil);
    const products = await client.callTool({ name: "list_products", arguments: {} });
    expect(structured<{ total: number }>(products).total).toBe(40); // table intact
  });
});
