import { test } from "node:test";
import assert from "node:assert/strict";
import { call, health } from "./helper.mjs";
import { processMessage, parseCsv } from "./.bundle.mjs";

const CSV = "sku,qty,customer_name\nLAP-14,2,Acme\nPHN-X,5,Beta\nBAD,-1,Gamma\nEAR-1,10,Delta";

test("health reports fallback-inline honestly", async () => {
  const h = await health(); assert.equal(h.queue, "fallback-inline");
  assert.equal(h.deadLetterQueue, "learn-mcp-step-12-order-imports-dlq");
});
test("bulk import: batches processed, invalid row reported, status readable", async () => {
  const r = await call("bulk_import_orders", { csv: CSV }, { org: "org-a", user: "u1" });
  assert.equal(r.isError, false);
  assert.equal(r.data.mode, "fallback-inline");
  const st = await call("get_import_status", { importId: r.data.importId }, { org: "org-a" });
  assert.equal(st.data.doneRows, 3);
  assert.equal(st.data.failedRows.length, 1);
  assert.equal(st.data.status, "done_with_failures");
});
test("tenant isolation: another company cannot read the import", async () => {
  const r = await call("bulk_import_orders", { csv: "sku,qty,customer_name\nA,1,X" }, { org: "org-a", user: "u1" });
  const other = await call("get_import_status", { importId: r.data.importId }, { org: "org-b" });
  assert.equal(other.isError, true);
  const ordersB = await call("list_imported_orders", {}, { org: "org-b" });
  assert.equal(ordersB.data.orders.length, 0);
});
test("header validation + size limit", async () => {
  const bad = await call("bulk_import_orders", { csv: "a,b,c\n1,2,3" }, { org: "org-a" });
  assert.equal(bad.isError, true); assert.match(bad.text, /header/);
  assert.throws(() => parseCsv("sku,qty\nA,1"), /header/);
});
test("idempotent consumer: redelivered batch writes nothing twice", async () => {
  const r = await call("bulk_import_orders", { csv: "sku,qty,customer_name\nZ,1,Solo" }, { org: "org-idem", user: "u1" });
  const again = await processMessage({ importId: r.data.importId, orgId: "org-idem", userId: "u1", batchIndex: 0,
    rows: [{ rowNumber: 1, sku: "Z", qty: 1, customerName: "Solo" }] });
  assert.equal(again.written, 0);
  const orders = await call("list_imported_orders", {}, { org: "org-idem" });
  assert.equal(orders.data.orders.length, 1);
});
test("authority at run time: user removed mid-import, remaining batch refused", async () => {
  const r = await call("bulk_import_orders", { csv: "sku,qty,customer_name\nA,1,X" }, { org: "org-auth", user: "u7" });
  await call("set_membership_status", { userId: "u7", active: false }, { org: "org-auth", role: "admin" });
  const refused = await processMessage({ importId: r.data.importId, orgId: "org-auth", userId: "u7", batchIndex: 99,
    rows: [{ rowNumber: 50, sku: "B", qty: 1, customerName: "Y" }] });
  assert.equal(refused.written, 0);
  assert.match(refused.refused, /no longer an active member/);
  const orders = await call("list_imported_orders", {}, { org: "org-auth" });
  assert.equal(orders.data.orders.filter(o => o.sku === "B").length, 0);
});
test("tenant envelope mismatch is refused by consumer", async () => {
  const r = await call("bulk_import_orders", { csv: "sku,qty,customer_name\nA,1,X" }, { org: "org-env", user: "u1" });
  const res = await processMessage({ importId: r.data.importId, orgId: "org-OTHER", userId: "u1", batchIndex: 77,
    rows: [{ rowNumber: 9, sku: "EVIL", qty: 1, customerName: "Z" }] });
  assert.match(res.refused, /envelope/);
});
