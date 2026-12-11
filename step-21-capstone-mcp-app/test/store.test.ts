// Store tests — MemoryStore behaviour, safety rules, demo seed.
import { describe, expect, it } from "vitest";
import { MemoryStore, DEMO_ORG_ID } from "../src/store.js";

const ORG = DEMO_ORG_ID;

describe("seed data", () => {
  it("seeds 40 products with locations and suppliers", async () => {
    const store = new MemoryStore();
    const { products, total } = await store.listProducts(ORG);
    expect(total).toBe(40);
    expect(products.map((p) => p.sku)).toContain("SKU-LAP-001");
    const mac = await store.getProduct(ORG, "SKU-LAP-001");
    expect(mac?.totalStock).toBe(6);
    expect(mac?.locations[0].locationName).toBe("Secure Cabinet");
    expect((await store.listSuppliers(ORG)).length).toBe(5);
  });

  it("flags low stock and oversold from the demo story", async () => {
    const store = new MemoryStore();
    const low = await store.getLowStock(ORG);
    expect(low.map((p) => p.sku)).toContain("SKU-PHN-011");
    expect(low.map((p) => p.sku)).toContain("SKU-WCH-019");
    // Genuine oversell: 5 in stock, 8 reserved by an open order.
    const switchOled = await store.getProduct(ORG, "SKU-GAM-040");
    expect(switchOled?.totalStock).toBe(5);
    expect(switchOled?.reserved).toBe(8);
    expect(switchOled?.available).toBe(-3);
    expect(switchOled?.isOversold).toBe(true);
    // Stale oversell: cancelled order must NOT reserve.
    const redmi = await store.getProduct(ORG, "SKU-PHN-011");
    expect(redmi?.reserved).toBe(0);
    expect(redmi?.isOversold).toBe(false);
  });
});

describe("adjust_stock safety", () => {
  it("refuses to take stock below zero", async () => {
    const store = new MemoryStore();
    await expect(store.adjustStock(ORG, "SKU-ACC-028", -61, "sale")).rejects.toThrow(/only 60 in stock/);
    const after = await store.getProduct(ORG, "SKU-ACC-028");
    expect(after?.totalStock).toBe(60);
  });

  it("adds and removes stock and logs movements", async () => {
    const store = new MemoryStore();
    const p = await store.adjustStock(ORG, "SKU-LAP-001", -5, "sale");
    expect(p.totalStock).toBe(1);
    const moves = await store.listMovements(ORG, "SKU-LAP-001");
    expect(moves[0].delta).toBe(-5);
    expect(moves[0].reason).toBe("sale");
  });

  it("rejects duplicate SKUs and negative prices", async () => {
    const store = new MemoryStore();
    await expect(store.addProduct(ORG, { sku: "SKU-LAP-001", name: "x", category: "y", description: "", price: 1, minQuantity: 1, unit: "unit" })).rejects.toThrow(/already exists/);
    await expect(store.addProduct(ORG, { sku: "SKU-NEW-001", name: "x", category: "y", description: "", price: -1, minQuantity: 1, unit: "unit" })).rejects.toThrow(/negative/);
  });
});

describe("purchase orders", () => {
  it("receives once and refuses the second receive (no double stock)", async () => {
    const store = new MemoryStore();
    const sups = await store.listSuppliers(ORG);
    const po = await store.createPurchaseOrder(ORG, sups[0].id, [{ sku: "SKU-AUD-023", qty: 10, unitPrice: 280 }]);
    expect(po.status).toBe("ordered");
    const received = await store.receivePurchaseOrder(ORG, po.id);
    expect(received.status).toBe("received");
    const sony = await store.getProduct(ORG, "SKU-AUD-023");
    expect(sony?.totalStock).toBe(16); // 6 + 10
    await expect(store.receivePurchaseOrder(ORG, po.id)).rejects.toThrow(/already received/);
    const sony2 = await store.getProduct(ORG, "SKU-AUD-023");
    expect(sony2?.totalStock).toBe(16);
  });

  it("cancelling an order releases its reservation", async () => {
    const store = new MemoryStore();
    const order = await store.createOrder(ORG, "SKU-LAP-004", 10);
    let hp = await store.getProduct(ORG, "SKU-LAP-004");
    expect(hp?.reserved).toBe(10);
    await store.cancelOrder(ORG, order.id);
    hp = await store.getProduct(ORG, "SKU-LAP-004");
    expect(hp?.reserved).toBe(0);
  });
});

describe("dashboard", () => {
  it("computes KPIs", async () => {
    const store = new MemoryStore();
    const d = await store.getDashboard(ORG);
    expect(d.totalProducts).toBe(40);
    expect(d.lowStockCount).toBeGreaterThan(0);
    expect(d.outOfStockCount).toBe(2); // Redmi Note 13 Pro + Amazfit GTR 4
    expect(d.openPurchaseOrders).toBe(1);
    expect(d.totalStockValue).toBeGreaterThan(0);
  });
});
