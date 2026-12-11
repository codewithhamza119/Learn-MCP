// Eval set runner (step 17) — the 30 prompts in test/eval-set.json.
// Each case runs against a FRESH seeded MemoryStore through a real MCP
// client, so cases cannot pollute each other. Two checks per case:
//   1. the expected tool (or prompt) exists and carries the expected screen;
//   2. a canned call of that tool succeeds (or fails exactly where the
//      prompt expects a refusal, e.g. removing 999 sugar).
// This is the scripted half of the eval; the manual half (a human asking
// these 30 prompts in claude.ai and ChatGPT and recording which tool the
// model actually chose) is recorded in NOTES.md after deploy.
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { buildServer } from "../src/server.js";
import { MemoryStore, DEMO_ORG_ID, DEMO_ORG_NAME } from "../src/store.js";
import evalSet from "./eval-set.json";

const WIDGETS = {
  dashboard: "<html>dashboard</html>",
  "adjust-stock": "<html>adjust</html>",
  "low-stock": "<html>low</html>",
  "po-card": "<html>po</html>",
};

async function connect() {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = buildServer(
    { orgId: DEMO_ORG_ID, orgName: DEMO_ORG_NAME, role: "manager" },
    new MemoryStore(),
    WIDGETS,
  );
  await server.connect(serverTransport);
  const client = new Client({ name: "eval-client", version: "1.0.0" }, { capabilities: {} });
  await client.connect(clientTransport);
  return client;
}

function structured<T>(result: unknown): T {
  return (result as { structuredContent: T }).structuredContent;
}

function isErr(result: unknown): boolean {
  return (result as { isError?: boolean }).isError === true;
}

// Canned call per prompt index: [args, assert(result)].
// Prompts that are MCP prompts (not tools) have no entry — they are
// checked via listPrompts instead.
const CALLS: Record<number, [Record<string, unknown>, (r: unknown) => void]> = {
  0: [{}, (r) => expect(structured<{ totalProducts: number }>(r).totalProducts).toBe(40)],
  1: [{}, (r) => expect(structured<{ items: unknown[] }>(r).items.length).toBeGreaterThan(0)],
  2: [{ query: "macbook" }, (r) => expect(structured<{ items: { sku: string }[] }>(r).items[0].sku).toBe("SKU-LAP-001")],
  3: [{ sku: "SKU-LAP-001" }, (r) => expect(structured<{ totalStock: number }>(r).totalStock).toBe(6)],
  4: [{ sku: "SKU-AUD-023", delta: 20, reason: "purchase" }, (r) => expect(structured<{ totalStock: number }>(r).totalStock).toBe(26)],
  5: [{ sku: "SKU-LAP-004", delta: -5, reason: "sale" }, (r) => expect(structured<{ totalStock: number }>(r).totalStock).toBe(3)],
  6: [{ sku: "SKU-ACC-028", from_location: "Display Shelf B", to_location: "Main Warehouse", qty: 10 }, (r) => expect(structured<{ totalStock: number }>(r).totalStock).toBe(60)],
  7: [{ supplier_id: "SUPPLIER", items: [{ sku: "SKU-LAP-003", qty: 50, unit_price: 1100 }] }, (r) => expect(structured<{ status: string }>(r).status).toBe("ordered")],
  8: [{}, (r) => expect(structured<{ purchaseOrders: unknown[] }>(r).purchaseOrders.length).toBeGreaterThan(0)],
  10: [{ category: "Accessories" }, (r) => expect(structured<{ total: number }>(r).total).toBe(7)],
  11: [{ max_price: 25 }, (r) => expect(structured<{ total: number }>(r).total).toBe(5)],
  12: [{}, (r) => expect(structured<{ topByValue: { sku: string }[] }>(r).topByValue[0].sku).toBe("SKU-LAP-003")],
  13: [{}, (r) => expect(structured<{ valueByCategory: { category: string }[] }>(r).valueByCategory[0].category).toBe("Laptops")],
  14: [{ barcode: "8901234567101" }, (r) => expect(structured<{ sku: string }>(r).sku).toBe("SKU-LAP-001")],
  15: [{}, (r) => expect(Array.isArray(structured<{ movements: unknown[] }>(r).movements)).toBe(true)],
  16: [{ sku: "SKU-LAP-001" }, (r) => expect(Array.isArray(structured<{ movements: unknown[] }>(r).movements)).toBe(true)],
  17: [{}, (r) => expect(structured<{ grandTotal: number }>(r).grandTotal).toBeGreaterThan(0)],
  18: [{}, (r) => expect(structured<{ grandTotal: number }>(r).grandTotal).toBeCloseTo(17601, 1)],
  19: [{}, (r) => expect(structured<{ count: number }>(r).count).toBe(40)],
  20: [{}, (r) => expect(structured<{ suppliers: unknown[] }>(r).suppliers.length).toBe(5)],
  21: [{ name: "Punjab Spices", contact: "x@example.com", terms: "Net 15" }, (r) => expect(structured<{ name: string }>(r).name).toBe("Punjab Spices")],
  22: [{ sku: "SKU-ACC-033", name: "Anker USB-C Hub 7-in-1", category: "Accessories", price: 34.99, min_quantity: 5 }, (r) => expect(structured<{ sku: string }>(r).sku).toBe("SKU-ACC-033")],
  23: [{ sku: "SKU-GAM-039", qty: 3 }, (r) => expect(structured<{ status: string }>(r).status).toBe("open")],
  24: [{ order_id: "ord_genuine" }, (r) => expect(structured<{ status: string }>(r).status).toBe("cancelled")],
  25: [{ po_id: "po_1001" }, (r) => expect(structured<{ status: string }>(r).status).toBe("received")],
  26: [{ sku: "SKU-ACC-028", delta: -999, reason: "sale" }, (r) => expect(isErr(r)).toBe(true)],
  28: [{}, (r) => expect(structured<{ orgName: string }>(r).orgName).toBe("Acme Distributors")],
  29: [{ in_stock_only: true, sort_by: "price" }, (r) => expect(structured<{ products: { sku: string }[] }>(r).products[0].sku).toBe("SKU-ACC-028")],
};

describe("eval set (30 prompts)", () => {
  it("every expected tool/prompt exists with the expected screen", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const { prompts } = await client.listPrompts();
    expect(evalSet.length).toBe(30);
    for (const entry of evalSet) {
      if (entry.expected_tool.endsWith(" (prompt)")) {
        const name = entry.expected_tool.replace(" (prompt)", "");
        expect(prompts.map((p) => p.name)).toContain(name);
      } else {
        const tool = tools.find((t) => t.name === entry.expected_tool);
        expect(tool, `missing tool ${entry.expected_tool}`).toBeDefined();
        const uri = (tool!._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri ?? null;
        expect(uri, `screen mismatch for ${entry.expected_tool}`).toBe(entry.expected_screen);
      }
    }
  });

  it("every tool-callable prompt runs and returns the expected result", async () => {
    for (const [idx, [args, assertFn]] of Object.entries(CALLS)) {
      const i = Number(idx);
      const entry = evalSet[i];
      const client = await connect();
      let callArgs: Record<string, unknown> = args;
      // Case 7 needs a real supplier id from this fresh store.
      if (i === 7) {
        const sups = await client.callTool({ name: "list_suppliers", arguments: {} });
        callArgs = { ...args, supplier_id: structured<{ suppliers: { id: string }[] }>(sups).suppliers[0].id };
      }
      const res = await client.callTool({ name: entry.expected_tool, arguments: callArgs });
      assertFn(res);
    }
  });
});
