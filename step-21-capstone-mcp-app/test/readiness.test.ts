// Real-world readiness tests (11 Dec 2026) — the enterprise gaps:
// audit trail, stock-adjustment reason codes, PO draft lifecycle,
// daily briefing, inventory report, supplier performance, rate limiting,
// and the widget tool-result unwrapper (ChatGPT "No product data yet" fix).
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { buildServer } from "../src/server.js";
import { MemoryStore, DEMO_ORG_ID, DEMO_ORG_NAME, type OrgContext } from "../src/store.js";
import { RateLimiter, rateLimitPerMin } from "../src/rate-limit.js";
import { toolResultStructured, toolResultText } from "../src/widgets/common.js";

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

describe("widget tool-result unwrapper (ChatGPT empty-card fix)", () => {
  it("reads structuredContent off the spec shape (params ARE the CallToolResult)", () => {
    const params = { structuredContent: { totalProducts: 40 }, content: [{ type: "text", text: "hi" }] };
    expect(toolResultStructured<{ totalProducts: number }>(params)).toEqual({ totalProducts: 40 });
    expect(toolResultText(params)).toBe("hi");
  });

  it("still accepts the wrapped shape as a fallback", () => {
    const params = { result: { structuredContent: { totalProducts: 40 }, content: [{ type: "text", text: "hi" }] } };
    expect(toolResultStructured<{ totalProducts: number }>(params)).toEqual({ totalProducts: 40 });
    expect(toolResultText(params)).toBe("hi");
  });

  it("returns undefined when there is no result at all", () => {
    expect(toolResultStructured({})).toBeUndefined();
    expect(toolResultText({})).toBeUndefined();
  });
});

describe("audit trail", () => {
  it("records who did what: adjust stock + add product appear with actor role", async () => {
    const { client } = await connect();
    await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-ACC-028", delta: -2, reason: "sale" } });
    await client.callTool({ name: "add_product", arguments: { sku: "SKU-TST-001", name: "Test Widget", category: "Accessories", price: 9, min_quantity: 1 } });
    const log = await client.callTool({ name: "get_audit_log", arguments: {} });
    const events = structured<{ events: { action: string; actorRole: string; entityId: string; summary: string }[] }>(log).events;
    expect(events.some((e) => e.action === "stock.adjusted" && e.entityId === "SKU-ACC-028" && e.actorRole === "manager")).toBe(true);
    expect(events.some((e) => e.action === "product.added" && e.entityId === "SKU-TST-001")).toBe(true);
    // Newest first: the product add happened after the adjust.
    expect(events[0].action).toBe("product.added");
  });

  it("filters by action and records the staff role", async () => {
    const { client } = await connect("staff");
    await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-ACC-028", delta: 1, reason: "recount" } });
    const filtered = await client.callTool({ name: "get_audit_log", arguments: { action: "stock.adjusted" } });
    const events = structured<{ events: { action: string; actorRole: string }[] }>(filtered).events;
    expect(events.length).toBe(1);
    expect(events[0].actorRole).toBe("staff");
    const empty = await client.callTool({ name: "get_audit_log", arguments: { action: "po.received" } });
    expect(structured<{ events: unknown[] }>(empty).events).toEqual([]);
  });

  it("move_stock is logged in stock history on both stores", async () => {
    const { client } = await connect();
    await client.callTool({ name: "move_stock", arguments: { sku: "SKU-ACC-028", from_location: "Display Shelf B", to_location: "Main Warehouse", qty: 5 } });
    const hist = await client.callTool({ name: "get_stock_history", arguments: { sku: "SKU-ACC-028", limit: 3 } });
    expect(textOf(hist)).toMatch(/moved 5 to Main Warehouse/);
  });
});

describe("stock adjustment reason codes", () => {
  it("stores [code] + reference in the movement reason", async () => {
    const { client } = await connect();
    await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-ACC-028", delta: -2, reason: "sold 2 at the counter", reason_code: "sale", reference: "ord_123" } });
    const hist = await client.callTool({ name: "get_stock_history", arguments: { sku: "SKU-ACC-028", limit: 1 } });
    const moves = structured<{ movements: { reason: string }[] }>(hist).movements;
    expect(moves[0].reason).toBe("[sale] sold 2 at the counter (ref: ord_123)");
  });

  it("plain free-text reasons still work unchanged (backward compatible)", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-ACC-028", delta: -2, reason: "sale" } });
    expect(isErr(res)).toBe(false);
    const hist = await client.callTool({ name: "get_stock_history", arguments: { sku: "SKU-ACC-028", limit: 1 } });
    expect(structured<{ movements: { reason: string }[] }>(hist).movements[0].reason).toBe("sale");
  });
});

describe("purchase order draft lifecycle", () => {
  async function draftPo(client: Client, supplierId: string) {
    const po = await client.callTool({
      name: "create_purchase_order",
      arguments: { supplier_id: supplierId, items: [{ sku: "SKU-AUD-023", qty: 5, unit_price: 280 }], draft: true },
    });
    return structured<{ id: string; status: string }>(po);
  }

  it("draft -> submit -> receive; a draft cannot be received", async () => {
    const { client } = await connect();
    const sups = await client.callTool({ name: "list_suppliers", arguments: {} });
    const supplierId = structured<{ suppliers: { id: string; name: string }[] }>(sups).suppliers.find((s) => s.name === "SoundWave Electronics")!.id;
    const before = structured<{ totalStock: number }>(await client.callTool({ name: "get_product", arguments: { sku: "SKU-AUD-023" } })).totalStock;

    const draft = await draftPo(client, supplierId);
    expect(draft.status).toBe("draft");
    const receiveDraft = await client.callTool({ name: "receive_purchase_order", arguments: { po_id: draft.id } });
    expect(isErr(receiveDraft)).toBe(true);
    expect(textOf(receiveDraft)).toMatch(/submit it first/);

    const submitted = await client.callTool({ name: "submit_purchase_order", arguments: { po_id: draft.id } });
    expect(structured<{ status: string }>(submitted).status).toBe("ordered");
    const resubmit = await client.callTool({ name: "submit_purchase_order", arguments: { po_id: draft.id } });
    expect(isErr(resubmit)).toBe(true);

    const received = await client.callTool({ name: "receive_purchase_order", arguments: { po_id: draft.id } });
    expect(structured<{ status: string }>(received).status).toBe("received");
    const after = structured<{ totalStock: number }>(await client.callTool({ name: "get_product", arguments: { sku: "SKU-AUD-023" } })).totalStock;
    expect(after).toBe(before + 5);
  });

  it("non-draft POs are still created as ordered (existing behaviour)", async () => {
    const { client } = await connect();
    const sups = await client.callTool({ name: "list_suppliers", arguments: {} });
    const supplierId = structured<{ suppliers: { id: string }[] }>(sups).suppliers[0].id;
    const po = await client.callTool({
      name: "create_purchase_order",
      arguments: { supplier_id: supplierId, items: [{ sku: "SKU-AUD-023", qty: 1, unit_price: 280 }] },
    });
    expect(structured<{ status: string }>(po).status).toBe("ordered");
  });
});

describe("daily briefing", () => {
  it("matches the dashboard and flags what needs attention", async () => {
    const { client } = await connect();
    const res = await client.callTool({ name: "get_daily_briefing", arguments: {} });
    const b = structured<{
      totalProducts: number; totalUnits: number; totalStockValue: number;
      lowStockCount: number; outOfStockCount: number; oversoldCount: number;
      openOrders: number; openPurchaseOrders: number; reorderCost: number;
      oversold: { sku: string }[]; lowStock: { sku: string; alreadyOnOrder: boolean }[];
    }>(res);
    expect(b.totalProducts).toBe(40);
    expect(b.totalUnits).toBe(441);
    expect(b.totalStockValue).toBe(89446);
    expect(b.lowStockCount).toBe(8);
    expect(b.outOfStockCount).toBe(2);
    expect(b.oversoldCount).toBe(1);
    expect(b.openOrders).toBe(1);
    expect(b.openPurchaseOrders).toBe(1);
    expect(b.oversold[0].sku).toBe("SKU-GAM-040");
    // Q30 is low but already on open PO po_1001 — excluded from the reorder cost.
    expect(b.lowStock.find((p) => p.sku === "SKU-AUD-025")?.alreadyOnOrder).toBe(true);
    expect(b.reorderCost).toBe(17601);
  });
});

describe("inventory report", () => {
  it("valuations match the dashboard; spend appears only after a PO is received", async () => {
    const { client } = await connect();
    const before = await client.callTool({ name: "get_inventory_report", arguments: { period_days: 30 } });
    const r0 = structured<{
      totalProducts: number; totalStockValue: number;
      movementSummary: { count: number; inboundUnits: number };
      supplierSpend: unknown[];
    }>(before);
    expect(r0.totalProducts).toBe(40);
    expect(r0.totalStockValue).toBe(89446);
    expect(r0.movementSummary.count).toBe(0);
    expect(r0.supplierSpend).toEqual([]);

    const sups = await client.callTool({ name: "list_suppliers", arguments: {} });
    const supplierId = structured<{ suppliers: { id: string; name: string }[] }>(sups).suppliers.find((s) => s.name === "SoundWave Electronics")!.id;
    const po = await client.callTool({
      name: "create_purchase_order",
      arguments: { supplier_id: supplierId, items: [{ sku: "SKU-AUD-023", qty: 5, unit_price: 280 }] },
    });
    await client.callTool({ name: "receive_purchase_order", arguments: { po_id: structured<{ id: string }>(po).id } });
    await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-ACC-028", delta: -3, reason: "sale" } });

    const after = await client.callTool({ name: "get_inventory_report", arguments: { period_days: 30 } });
    const r1 = structured<{
      movementSummary: { inboundUnits: number; outboundUnits: number; netUnits: number; count: number };
      topMovers: { sku: string }[];
      supplierSpend: { supplierName: string; totalSpend: number; poCount: number }[];
    }>(after);
    expect(r1.movementSummary.inboundUnits).toBe(5);
    expect(r1.movementSummary.outboundUnits).toBe(3);
    expect(r1.movementSummary.netUnits).toBe(2);
    expect(r1.topMovers[0].sku).toBe("SKU-AUD-023");
    expect(r1.supplierSpend).toEqual([{ supplierId: supplierId, supplierName: "SoundWave Electronics", totalSpend: 1400, poCount: 1 }]);
  });
});

describe("supplier performance", () => {
  it("counts POs by status and spend from received POs only", async () => {
    const { client } = await connect();
    const before = await client.callTool({ name: "get_supplier_performance", arguments: {} });
    const perf0 = structured<{ suppliers: { supplierName: string; totalPOs: number; orderedPOs: number; receivedPOs: number; receivedSpend: number; productsLinked: number }[] }>(before).suppliers;
    const swe0 = perf0.find((s) => s.supplierName === "SoundWave Electronics")!;
    // Seeded po_1001 is ordered, not received: spend is still zero.
    expect(swe0.totalPOs).toBe(1);
    expect(swe0.orderedPOs).toBe(1);
    expect(swe0.receivedPOs).toBe(0);
    expect(swe0.receivedSpend).toBe(0);
    expect(swe0.productsLinked).toBe(6);

    const po = await client.callTool({
      name: "create_purchase_order",
      arguments: { supplier_id: structured<{ suppliers: { id: string; name: string }[] }>(await client.callTool({ name: "list_suppliers", arguments: {} })).suppliers.find((s) => s.name === "SoundWave Electronics")!.id, items: [{ sku: "SKU-AUD-023", qty: 5, unit_price: 280 }] },
    });
    await client.callTool({ name: "receive_purchase_order", arguments: { po_id: structured<{ id: string }>(po).id } });

    const after = await client.callTool({ name: "get_supplier_performance", arguments: {} });
    const swe1 = structured<{ suppliers: { supplierName: string; receivedPOs: number; receivedSpend: number; itemsSupplied: number }[] }>(after).suppliers.find((s) => s.supplierName === "SoundWave Electronics")!;
    expect(swe1.receivedPOs).toBe(1);
    expect(swe1.receivedSpend).toBe(1400);
    expect(swe1.itemsSupplied).toBe(5);
  });
});

describe("rate limiter", () => {
  it("allows up to the budget per minute per company, then refuses", () => {
    let now = 1_700_000_000_000;
    const limiter = new RateLimiter(() => now);
    expect(limiter.allow("org_a", 3)).toBe(true);
    expect(limiter.allow("org_a", 3)).toBe(true);
    expect(limiter.allow("org_a", 3)).toBe(true);
    expect(limiter.allow("org_a", 3)).toBe(false);
    // Another company is unaffected.
    expect(limiter.allow("org_b", 3)).toBe(true);
    // Next minute the budget resets.
    now += 61_000;
    expect(limiter.allow("org_a", 3)).toBe(true);
  });

  it("parses the env budget with a safe default", () => {
    expect(rateLimitPerMin(undefined)).toBe(120);
    expect(rateLimitPerMin("60")).toBe(60);
    expect(rateLimitPerMin("not-a-number")).toBe(120);
    expect(rateLimitPerMin("0")).toBe(1);
    expect(rateLimitPerMin("99999")).toBe(10000);
  });
});
