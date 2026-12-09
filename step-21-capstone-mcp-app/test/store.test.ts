// Store tests — MemoryStore behaviour, safety rules, demo seed.
import { describe, expect, it } from "vitest";
import { MemoryStore, DEMO_ORG_ID } from "../src/store.js";

const ORG = DEMO_ORG_ID;

describe("seed data", () => {
  it("seeds 8 products with locations and suppliers", async () => {
    const store = new MemoryStore();
    const { products, total } = await store.listProducts(ORG);
    expect(total).toBe(8);
    expect(products.map((p) => p.sku)).toContain("SKU-TEA-001");
    const tea = await store.getProduct(ORG, "SKU-TEA-001");
    expect(tea?.totalStock).toBe(145);
    expect(tea?.locations[0].locationName).toBe("Shelf A1");
    expect((await store.listSuppliers(ORG)).length).toBe(2);
  });

  it("flags low stock and oversold from the demo story", async () => {
    const store = new MemoryStore();
    const low = await store.getLowStock(ORG);
    expect(low.map((p) => p.sku)).toContain("SKU-OIL-003");
    expect(low.map((p) => p.sku)).toContain("SKU-FLOUR-006");
    // Genuine oversell: 5 in stock, 8 reserved by an open order.
    const dates = await store.getProduct(ORG, "SKU-DATES-007");
    expect(dates?.totalStock).toBe(5);
    expect(dates?.reserved).toBe(8);
    expect(dates?.available).toBe(-3);
    expect(dates?.isOversold).toBe(true);
    // Stale oversell: cancelled order must NOT reserve.
    const almonds = await store.getProduct(ORG, "SKU-ALM-008");
    expect(almonds?.reserved).toBe(0);
    expect(almonds?.isOversold).toBe(false);
  });
});

describe("adjust_stock safety", () => {
  it("refuses to take stock below zero", async () => {
    const store = new MemoryStore();
    await expect(store.adjustStock(ORG, "SKU-SUG-004", -13, "sale")).rejects.toThrow(/only 12 in stock/);
    const after = await store.getProduct(ORG, "SKU-SUG-004");
    expect(after?.totalStock).toBe(12);
  });

  it("adds and removes stock and logs movements", async () => {
    const store = new MemoryStore();
    const p = await store.adjustStock(ORG, "SKU-TEA-001", -5, "sale");
    expect(p.totalStock).toBe(140);
    const moves = await store.listMovements(ORG, "SKU-TEA-001");
    expect(moves[0].delta).toBe(-5);
    expect(moves[0].reason).toBe("sale");
  });

  it("rejects duplicate SKUs and negative prices", async () => {
    const store = new MemoryStore();
    await expect(store.addProduct(ORG, { sku: "SKU-TEA-001", name: "x", category: "y", description: "", price: 1, minQuantity: 1, unit: "pack" })).rejects.toThrow(/already exists/);
    await expect(store.addProduct(ORG, { sku: "SKU-NEW-001", name: "x", category: "y", description: "", price: -1, minQuantity: 1, unit: "pack" })).rejects.toThrow(/negative/);
  });
});

describe("purchase orders", () => {
  it("receives once and refuses the second receive (no double stock)", async () => {
    const store = new MemoryStore();
    const sups = await store.listSuppliers(ORG);
    const po = await store.createPurchaseOrder(ORG, sups[0].id, [{ sku: "SKU-OIL-003", qty: 10, unitPrice: 3.4 }]);
    expect(po.status).toBe("ordered");
    const received = await store.receivePurchaseOrder(ORG, po.id);
    expect(received.status).toBe("received");
    const oil = await store.getProduct(ORG, "SKU-OIL-003");
    expect(oil?.totalStock).toBe(28); // 18 + 10
    await expect(store.receivePurchaseOrder(ORG, po.id)).rejects.toThrow(/already received/);
    const oil2 = await store.getProduct(ORG, "SKU-OIL-003");
    expect(oil2?.totalStock).toBe(28);
  });

  it("cancelling an order releases its reservation", async () => {
    const store = new MemoryStore();
    const order = await store.createOrder(ORG, "SKU-RICE-002", 10);
    let rice = await store.getProduct(ORG, "SKU-RICE-002");
    expect(rice?.reserved).toBe(10);
    await store.cancelOrder(ORG, order.id);
    rice = await store.getProduct(ORG, "SKU-RICE-002");
    expect(rice?.reserved).toBe(0);
  });
});

describe("dashboard", () => {
  it("computes KPIs", async () => {
    const store = new MemoryStore();
    const d = await store.getDashboard(ORG);
    expect(d.totalProducts).toBe(8);
    expect(d.lowStockCount).toBeGreaterThan(0);
    expect(d.outOfStockCount).toBe(1); // flour
    expect(d.openPurchaseOrders).toBe(1);
    expect(d.totalStockValue).toBeGreaterThan(0);
  });
});
