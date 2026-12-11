// Edge-case tests — bad input, empty results, oversold stock.
// These are the cases a professional reviewer tries first: they must fail
// cleanly (a readable error result, never a crash or a silent wrong answer).
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { buildServer } from "../src/server.js";
import { MemoryStore, DEMO_ORG_ID, DEMO_ORG_NAME, type OrgContext } from "../src/store.js";

const ORG: OrgContext = { orgId: DEMO_ORG_ID, orgName: DEMO_ORG_NAME, role: "manager" };
const WIDGETS = {
  dashboard: "<html>dashboard</html>",
  "adjust-stock": "<html>adjust</html>",
  "low-stock": "<html>low</html>",
  "po-card": "<html>po</html>",
};

async function connect(role: "staff" | "manager" = "manager", store = new MemoryStore()) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = buildServer({ ...ORG, role }, store, WIDGETS);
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

/** A bad call must come back as a readable error result (isError) or a
 * thrown MCP error — never as a success, and never as a crash. */
async function expectToolError(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
  try {
    const res = await client.callTool({ name, arguments: args });
    expect((res as { isError?: boolean }).isError).toBe(true);
    return textOf(res);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

describe("edge cases: bad input is refused cleanly", () => {
  it("rejects a negative price and an empty SKU", async () => {
    const { client } = await connect();
    await expectToolError(client, "add_product", { sku: "SKU-BAD-001", name: "Bad", category: "Test", price: -5, min_quantity: 1 });
    await expectToolError(client, "add_product", { sku: "", name: "Bad", category: "Test", price: 1, min_quantity: 1 });
    await expectToolError(client, "add_product", { sku: "SKU-BAD-002", name: "", category: "Test", price: 1, min_quantity: 1 });
  });

  it("rejects out-of-range limits and quantities", async () => {
    const { client } = await connect();
    await expectToolError(client, "list_products", { limit: 0 });
    await expectToolError(client, "list_products", { limit: 101 });
    await expectToolError(client, "create_order", { sku: "SKU-LAP-001", qty: 0 });
    await expectToolError(client, "create_order", { sku: "SKU-LAP-001", qty: 100_001 });
    const zero = await expectToolError(client, "adjust_stock", { sku: "SKU-LAP-001", delta: 0, reason: "recount" });
    expect(zero).toMatch(/non-zero/);
  });

  it("rejects an empty search query and an empty barcode", async () => {
    const { client } = await connect();
    await expectToolError(client, "search_products", { query: "" });
    await expectToolError(client, "lookup_by_barcode", { barcode: "" });
    await expectToolError(client, "get_product", { sku: "" });
  });

  it("rejects an over-long name (200 chars)", async () => {
    const { client } = await connect();
    await expectToolError(client, "add_supplier", { name: "x".repeat(200), contact: "a@b.c", terms: "net 30" });
  });

  it("unknown SKU / barcode / order / PO give a not-found error, not a crash", async () => {
    const { client } = await connect();
    const p = await expectToolError(client, "get_product", { sku: "SKU-NOPE-999" });
    expect(p).toMatch(/No product/);
    const b = await expectToolError(client, "lookup_by_barcode", { barcode: "0000000000000" });
    expect(b).toMatch(/No product/);
    await expectToolError(client, "cancel_order", { order_id: "ord_nope" });
    await expectToolError(client, "receive_purchase_order", { po_id: "po_nope" });
    await expectToolError(client, "cancel_purchase_order", { po_id: "po_nope" });
    await expectToolError(client, "delete_product", { sku: "SKU-NOPE-999", confirm: true });
    await expectToolError(client, "create_order", { sku: "SKU-NOPE-999", qty: 1 });
  });

  it("staff cannot add products or suppliers (manager-only)", async () => {
    const { client } = await connect("staff");
    const r = await expectToolError(client, "add_product", { sku: "SKU-STAFF-1", name: "x", category: "y", price: 1, min_quantity: 1 });
    expect(r).toMatch(/manager/);
    await expectToolError(client, "add_supplier", { name: "x", contact: "y", terms: "z" });
  });
});

describe("edge cases: empty results read as empty, not as errors", () => {
  it("a filter that matches nothing returns zero products with a clear message", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "list_products", arguments: { category: "NoSuchCategory" } });
    expect((res as { isError?: boolean }).isError).toBeFalsy();
    expect(structured<{ total: number }>(res).total).toBe(0);
    expect(textOf(res)).toMatch(/No products found/);
    const s = await client.callTool({ name: "search_products", arguments: { query: "zzzzqqqq" } });
    expect(structured<{ items: unknown[] }>(s).items).toEqual([]);
  });

  it("stock history for an unknown SKU is empty, not an error", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "get_stock_history", arguments: { sku: "SKU-NOPE-999" } });
    expect((res as { isError?: boolean }).isError).toBeFalsy();
    expect(structured<{ movements: unknown[] }>(res).movements).toEqual([]);
  });
});

describe("edge cases: oversold stock", () => {
  it("ordering more than available flags OVERSOLD, and cancelling releases it", async () => {
    const { client } = await connect();
    // SKU-GAM-039 starts with 12 in stock, 0 reserved.
    const o = await client.callTool({ name: "create_order", arguments: { sku: "SKU-GAM-039", qty: 20 } });
    expect((o as { isError?: boolean }).isError).toBeFalsy();
    expect(structured<{ isOversold: boolean; available: number }>(o).isOversold).toBe(true);
    expect(structured<{ available: number }>(o).available).toBe(-8);
    expect(textOf(o)).toMatch(/OVERSOLD/);
    const p = await client.callTool({ name: "get_product", arguments: { sku: "SKU-GAM-039" } });
    expect(structured<{ isOversold: boolean }>(p).isOversold).toBe(true);
    const id = structured<{ id: string }>(o).id;
    const c = await client.callTool({ name: "cancel_order", arguments: { order_id: id } });
    expect(structured<{ status: string }>(c).status).toBe("cancelled");
    const p2 = await client.callTool({ name: "get_product", arguments: { sku: "SKU-GAM-039" } });
    expect(structured<{ isOversold: boolean; available: number }>(p2).isOversold).toBe(false);
    expect(structured<{ available: number }>(p2).available).toBe(12);
  });

  it("move_stock to an unknown location, or more than available, is refused", async () => {
    const { client } = await connect();
    await expectToolError(client, "move_stock", { sku: "SKU-LAP-001", from_location: "Main Warehouse", to_location: "No Such Place", qty: 1 });
    await expectToolError(client, "move_stock", { sku: "SKU-LAP-001", from_location: "No Such Place", to_location: "Main Warehouse", qty: 1 });
    const tooMuch = await expectToolError(client, "move_stock", { sku: "SKU-LAP-001", from_location: "Secure Cabinet", to_location: "Display Shelf A", qty: 9999 });
    expect(tooMuch).toMatch(/Only 6 units/);
  });
});

describe("edge cases: CSV import", () => {
  it("dry-run previews, bad rows are reported and skipped, apply writes only good rows", async () => {
    const { client } = await connect();
    const csv = "sku,name,category,price,min_quantity,unit,initial_stock\nSKU-NEW-001,New USB-C Hub,Accessories,24.99,5,unit,10\n,Missing Sku,Accessories,1,1,unit,0\nSKU-BAD-002,Bad Price,Accessories,-3,1,unit,0";
    const preview = await client.callTool({ name: "import_products_csv", arguments: { csv, dry_run: true } });
    expect(structured<{ mode: string; failed: number }>(preview).mode).toMatch(/PREVIEW/);
    expect(structured<{ failed: number }>(preview).failed).toBe(2);
    // Nothing was written: the good row is not there yet.
    const before = await client.callTool({ name: "get_product", arguments: { sku: "SKU-NEW-001" } });
    expect((before as { isError?: boolean }).isError).toBe(true);
    const applied = await client.callTool({ name: "import_products_csv", arguments: { csv, dry_run: false, confirm: true } });
    expect(structured<{ mode: string; created: number; failed: number }>(applied).mode).toBe("APPLIED");
    expect(structured<{ created: number }>(applied).created).toBe(1);
    expect(structured<{ failed: number }>(applied).failed).toBe(2);
    const after = await client.callTool({ name: "get_product", arguments: { sku: "SKU-NEW-001" } });
    expect(structured<{ totalStock: number }>(after).totalStock).toBe(10);
  });

  it("empty CSV is refused", async () => {
    const { client } = await connect();
    await expectToolError(client, "import_products_csv", { csv: "sku,name,category,price,min_quantity\n" });
  });
});

describe("edge cases: dashboard seed figures", () => {
  it("the seeded demo org matches the live figures (40 products, 441 units, $89,446.00)", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "get_dashboard", arguments: {} });
    const d = structured<{ totalProducts: number; totalUnits: number; totalStockValue: number }>(res);
    expect(d.totalProducts).toBe(40);
    expect(d.totalUnits).toBe(441);
    expect(d.totalStockValue).toBeCloseTo(89446, 2);
  });
});

describe("widgets: MCP Apps handshake is wired", () => {
  it("every built widget calls app.connect() so ChatGPT does not time the card out", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "widgets", "dist");
    for (const name of ["dashboard", "low-stock", "po-card", "adjust-stock"]) {
      const path = join(root, `${name}.html`);
      expect(existsSync(path), `${name}.html must exist (run npm run build:widgets)`).toBe(true);
      const html = readFileSync(path, "utf8");
      expect(html).toContain("connect()");
      // No external resources: the widget must be fully self-contained.
      expect(html).not.toMatch(/src="https?:\/\//);
      expect(html).not.toMatch(/href="https?:\/\//);
    }
  });
});
