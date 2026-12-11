// NeonStore bootstrap tests — the SQL client is injected (no live DB, and
// vi.mock cannot intercept the driver's require() inside src/store.ts).
// Proves ensureOrg creates the 4 default locations for a fresh org, so
// stock writes (CSV import / add_product initial stock / receive PO /
// adjust) have a location to land in, and skips the bootstrap when the
// org already has locations.
import { describe, expect, it } from "vitest";
import { NeonStore, type SqlClient } from "../src/store.js";

function fakeDb() {
  const calls: { sql: string; values: unknown[] }[] = [];
  let locationsExist = false;
  const sql: SqlClient = async (strings, ...values) => {
    const text = strings.reduce(
      (acc, s, i) => acc + s + (i < values.length ? `__V${i}__` : ""),
      "",
    );
    calls.push({ sql: text, values });
    if (/FROM locations/i.test(text)) return locationsExist ? [{ id: "loc_x" }] : [];
    return [];
  };
  return {
    calls,
    sql,
    setLocationsExist: (v: boolean) => {
      locationsExist = v;
    },
  };
}

describe("NeonStore location bootstrap", () => {
  it("creates the 4 default locations for a fresh org", async () => {
    const db = fakeDb();
    const store = new NeonStore("postgres://test/bootstrap-1", db.sql);
    await store.ensureOrg({ orgId: "org_boot1", orgName: "Boot 1", role: "manager" });
    const inserts = db.calls.filter((c) => /INSERT INTO locations/i.test(c.sql));
    expect(inserts.length).toBe(4);
    // (id, org_id, name, parent_id)
    expect(inserts.map((c) => c.values[2])).toEqual([
      "Main Warehouse",
      "Display Shelf A",
      "Display Shelf B",
      "Secure Cabinet",
    ]);
    expect(inserts[0].values[0]).toBe("loc_org_boot1_main_warehouse");
    expect(inserts[0].values[3]).toBe(null);
    expect(inserts[1].values[0]).toBe("loc_org_boot1_display_shelf_a");
    expect(inserts[1].values[3]).toBe("loc_org_boot1_main_warehouse");
  });

  it("skips the bootstrap when the org already has locations", async () => {
    const db = fakeDb();
    db.setLocationsExist(true);
    const store = new NeonStore("postgres://test/bootstrap-2", db.sql);
    await store.ensureOrg({ orgId: "org_boot2", orgName: "Boot 2", role: "manager" });
    expect(db.calls.filter((c) => /INSERT INTO locations/i.test(c.sql)).length).toBe(0);
  });
});

describe("NeonStore listProducts batching", () => {
  it("lists N products in 3 queries total, however large the catalog", async () => {
    // Regression: listProducts used to fire withStock() per product (2 Neon
    // queries each, concurrently) — 8 products worked, 29 failed outright.
    // Stock + reservations now come from two aggregate queries.
    const products = [
      { id: "prd_a", org_id: "org_batch", sku: "SKU-LAP-001", name: "MacBook Air", category: "Laptops", description: "", price: 999, min_quantity: 3, unit: "unit", barcode: "8901234567101", supplier_id: null, created_at: "2026-12-11T00:00:00Z" },
      { id: "prd_b", org_id: "org_batch", sku: "SKU-GAM-040", name: "Switch OLED", category: "Gaming", description: "", price: 349, min_quantity: 2, unit: "unit", barcode: "8901234567140", supplier_id: null, created_at: "2026-12-11T00:00:00Z" },
      { id: "prd_c", org_id: "org_batch", sku: "SKU-PHN-011", name: "Redmi Note 13 Pro", category: "Smartphones", description: "", price: 329, min_quantity: 5, unit: "unit", barcode: "8901234567111", supplier_id: null, created_at: "2026-12-11T00:00:00Z" },
    ];
    const calls: string[] = [];
    const sql: SqlClient = async (strings) => {
      const text = strings.join(" ");
      calls.push(text);
      if (/FROM products/i.test(text)) return products;
      if (/FROM stock/i.test(text)) return [
        { product_id: "prd_a", location_id: "loc_1", location_name: "Secure Cabinet", quantity: 6 },
        { product_id: "prd_b", location_id: "loc_1", location_name: "Secure Cabinet", quantity: 5 },
      ];
      if (/FROM orders/i.test(text)) return [{ sku: "SKU-GAM-040", reserved: 8 }];
      return [];
    };
    const store = new NeonStore("postgres://test/batch-1", sql);
    const { products: out, total } = await store.listProducts("org_batch");
    expect(calls.length).toBe(3);
    expect(total).toBe(3);
    const mac = out.find((p) => p.sku === "SKU-LAP-001")!;
    const sw = out.find((p) => p.sku === "SKU-GAM-040")!;
    const redmi = out.find((p) => p.sku === "SKU-PHN-011")!;
    expect(mac.totalStock).toBe(6);
    expect(mac.locations[0].locationName).toBe("Secure Cabinet");
    expect(sw.reserved).toBe(8);
    expect(sw.available).toBe(-3);
    expect(sw.isOversold).toBe(true);
    expect(redmi.totalStock).toBe(0);
    expect(redmi.isLow).toBe(true);
  });
});
