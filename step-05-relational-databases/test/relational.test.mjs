import { test } from "node:test";
import assert from "node:assert/strict";
import { FLAT_ROWS, DB, normalize } from "../src/sales-data.ts";
import { QUESTIONS, compareDesigns } from "../src/questions.ts";
import { findUnscopedQuery } from "../src/neon.ts";
import worker from "../src/index.ts";

test("normalize: repeated facts collapse, no rows lost, org on every row", () => {
  const db = normalize(FLAT_ROWS);
  assert.equal(db.orderItems.length, FLAT_ROWS.length);
  assert.ok(db.customers.length < FLAT_ROWS.length / 5);
  for (const t of [db.customers, db.categories, db.products, db.orders]) {
    for (const r of t) assert.ok(r.orgId === "org_acme" || r.orgId === "org_globex");
  }
  // 3NF spot-check: products carry category_id, never the category name.
  for (const p of db.products) assert.ok(!("category" in p) && p.categoryId.includes(":"));
  // Revenue preserved by the transform, per company.
  for (const org of ["org_acme", "org_globex"]) {
    const flat = FLAT_ROWS.filter((r) => r.orgId === org).reduce((s, r) => s + r.quantity * r.unitPrice, 0);
    const orderOrg = new Map(db.orders.map((o) => [o.id, o.orgId]));
    const norm = db.orderItems.filter((i) => orderOrg.get(i.orderId) === org).reduce((s, i) => s + i.quantity * i.unitPrice, 0);
    assert.equal(norm, flat);
  }
});

test("ten questions: all SQL tenant-scoped, all answer, companies differ", () => {
  assert.equal(QUESTIONS.length, 10);
  assert.equal(findUnscopedQuery(QUESTIONS.map((q) => q.sql)), null);
  for (const q of QUESTIONS) {
    const a = q.run("org_acme"); const g = q.run("org_globex");
    assert.ok(a !== undefined && g !== undefined, q.id);
    assert.notDeepEqual(a, g, `${q.id} must be company-scoped`);
  }
  const total = QUESTIONS.find((q) => q.id === "total_revenue").run("org_acme");
  const monthly = QUESTIONS.find((q) => q.id === "monthly_revenue").run("org_acme");
  assert.equal(monthly.length, 12);
  assert.ok(Math.abs(monthly.reduce((s, m) => s + m.revenue, 0) - total.revenue) < 0.01);
});

test("compare_designs shows the three anomalies with real row counts", () => {
  const c = compareDesigns("org_acme", "total_revenue");
  assert.match(c.anomalies.update, /editing \d+ rows/);
  assert.match(c.anomalies.insert, /no order yet/);
  assert.match(c.anomalies.delete, /erases the customer/);
  assert.ok(c.flatTableCheck.totalRevenueFromFlat > 0);
});

async function rpc(headers, name, args) {
  const res = await worker.fetch(new Request("https://x.example/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), { DEMO_MODE: "true" });
  return (await res.json()).result;
}

test("MCP tools: schema + question scoped to caller, unknown question refused", async () => {
  const schema = await rpc({}, "describe_schema", {});
  assert.equal(schema.structuredContent.orgId, "org_acme");
  assert.ok(schema.structuredContent.tables.some((t) => t.name === "order_items"));
  const globex = await rpc({ "x-demo-user": "user_clara" }, "answer_business_question", { question: "total_revenue" });
  assert.equal(globex.structuredContent.orgId, "org_globex");
  assert.match(globex.structuredContent.dataSource, /in-memory demo/);
  const bad = await rpc({}, "answer_business_question", { question: "drop_tables" });
  assert.equal(bad.isError, true);
});
