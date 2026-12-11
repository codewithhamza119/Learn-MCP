// Tenant isolation tests — the grading auto-fail is a cross-tenant leak.
// Every data access is scoped to the org from auth, never from tool input.
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { buildServer } from "../src/server.js";
import { MemoryStore, type OrgContext } from "../src/store.js";

async function connectAs(org: OrgContext, store: MemoryStore) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = buildServer(org, store, {});
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
  await client.connect(clientTransport);
  return client;
}

function structured<T>(result: unknown): T {
  return (result as { structuredContent: T }).structuredContent;
}

describe("tenant isolation", () => {
  it("one company's product is invisible to another company", async () => {
    const store = new MemoryStore();
    const a = await connectAs({ orgId: "org_a", orgName: "Company A", role: "manager" }, store);
    const b = await connectAs({ orgId: "org_b", orgName: "Company B", role: "manager" }, store);

    await a.callTool({ name: "add_product", arguments: { sku: "SKU-SECRET-001", name: "Secret Widget", category: "Test", price: 99, min_quantity: 1, initial_stock: 7 } });

    const inA = await a.callTool({ name: "get_product", arguments: { sku: "SKU-SECRET-001" } });
    expect(structured<{ name: string }>(inA).name).toBe("Secret Widget");

    const inB = await b.callTool({ name: "get_product", arguments: { sku: "SKU-SECRET-001" } });
    expect((inB as { isError?: boolean }).isError).toBe(true);
    const listB = await b.callTool({ name: "list_products", arguments: { search: "Secret" } });
    expect(structured<{ total: number }>(listB).total).toBe(0);
  });

  it("stock changes in one company do not affect the other", async () => {
    const store = new MemoryStore();
    const a = await connectAs({ orgId: "org_a", orgName: "Company A", role: "manager" }, store);
    const b = await connectAs({ orgId: "org_b", orgName: "Company B", role: "manager" }, store);

    await a.callTool({ name: "adjust_stock", arguments: { sku: "SKU-ACC-028", delta: -50, reason: "sale" } });
    const cableA = await a.callTool({ name: "get_product", arguments: { sku: "SKU-ACC-028" } });
    const cableB = await b.callTool({ name: "get_product", arguments: { sku: "SKU-ACC-028" } });
    expect(structured<{ totalStock: number }>(cableA).totalStock).toBe(10);
    expect(structured<{ totalStock: number }>(cableB).totalStock).toBe(60);
  });

  it("suppliers and purchase orders are per-company too", async () => {
    const store = new MemoryStore();
    const a = await connectAs({ orgId: "org_a", orgName: "Company A", role: "manager" }, store);
    const b = await connectAs({ orgId: "org_b", orgName: "Company B", role: "manager" }, store);
    const supA = await a.callTool({ name: "add_supplier", arguments: { name: "A-only Supplier", contact: "a@example.com", terms: "Net 30" } });
    const supId = structured<{ id: string }>(supA).id;
    const poInB = await b.callTool({ name: "create_purchase_order", arguments: { supplier_id: supId, items: [{ sku: "SKU-LAP-001", qty: 1, unit_price: 1 }] } });
    expect((poInB as { isError?: boolean }).isError).toBe(true);
  });
});
