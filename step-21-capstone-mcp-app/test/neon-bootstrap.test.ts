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
      "Shelf A1",
      "Shelf A2",
      "Cold Room",
    ]);
    expect(inserts[0].values[0]).toBe("loc_org_boot1_main_warehouse");
    expect(inserts[0].values[3]).toBe(null);
    expect(inserts[1].values[0]).toBe("loc_org_boot1_shelf_a1");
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
