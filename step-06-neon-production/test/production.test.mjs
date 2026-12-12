import { test } from "node:test";
import assert from "node:assert/strict";
import { listOrders, getOrder, salesSummary, createOrder, state, SQL } from "../src/orders.ts";
import { findUnscopedQuery } from "../src/neon.ts";
import { DEMO_USERS } from "../src/identity.ts";

const acme = { ...DEMO_USERS.user_ayesha, via: "demo" };
const globex = { ...DEMO_USERS.user_clara, via: "demo" };

test("cursor pagination walks every order exactly once, in order", () => {
  const seen = []; let cursor;
  do {
    const page = listOrders(acme, { limit: 7, cursor });
    seen.push(...page.orders.map((o) => o.id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  assert.equal(seen.length, state.orders.filter((o) => o.orgId === "org_acme").length);
  assert.equal(new Set(seen).size, seen.length);
  assert.ok(seen.every((id) => id.startsWith("ACME-") || id.startsWith("ORD-")));
  assert.throws(() => listOrders(acme, { cursor: "not-a-cursor!!" }), /Invalid cursor/);
});

test("filters compose and stay inside the company", () => {
  const jan = listOrders(acme, { from: "2026-01-01", to: "2026-01-31", limit: 50 });
  assert.ok(jan.orders.every((o) => o.orderDate.startsWith("2026-01")));
  const big = listOrders(acme, { minTotal: 50000, limit: 50 });
  assert.ok(big.orders.every((o) => o.total >= 50000));
  const g = listOrders(globex, { limit: 50 });
  assert.ok(g.orders.every((o) => o.id.startsWith("GLBX-")));
});

test("get_order: cross-company id and unknown id fail identically", () => {
  const globexOrder = state.orders.find((o) => o.orgId === "org_globex");
  assert.throws(() => getOrder(acme, globexOrder.id), /No order .* in your company/);
  assert.throws(() => getOrder(acme, "ORD-DOES-NOT-EXIST"), /No order .* in your company/);
});

test("summary groups agree on total revenue", () => {
  const byMonth = salesSummary(acme, "month").rows;
  const byProduct = salesSummary(acme, "product").rows;
  const byCustomer = salesSummary(acme, "customer").rows;
  const sum = (rows) => Math.round(rows.reduce((s, r) => s + r.revenue, 0) * 100) / 100;
  assert.equal(sum(byMonth), sum(byProduct));
  assert.equal(sum(byMonth), sum(byCustomer));
  assert.equal(byMonth.length, 12);
});

test("create_order is transactional: any bad line creates nothing", () => {
  const before = state.orders.length;
  const acmeCustomer = state.customers.find((c) => c.orgId === "org_acme");
  const acmeProduct = state.products.find((p) => p.orgId === "org_acme");
  const globexProduct = state.products.find((p) => p.orgId === "org_globex");
  assert.throws(() => createOrder(acme, { customerId: acmeCustomer.id, items: [{ productId: acmeProduct.id, quantity: 2 }, { productId: globexProduct.id, quantity: 1 }] }), /not in your company/);
  assert.throws(() => createOrder(acme, { customerId: "GLBX-C1", items: [{ productId: acmeProduct.id, quantity: 1 }] }), /not in your company/);
  assert.throws(() => createOrder(acme, { customerId: acmeCustomer.id, items: [{ productId: acmeProduct.id, quantity: 0 }] }), /whole number/);
  assert.throws(() => createOrder(acme, { customerId: acmeCustomer.id, items: [{ productId: acmeProduct.id, quantity: 1 }, { productId: acmeProduct.id, quantity: 2 }] }), /appears twice/);
  assert.equal(state.orders.length, before);
  const created = createOrder(acme, { customerId: acmeCustomer.id, items: [{ productId: acmeProduct.id, quantity: 3 }] });
  assert.equal(created.total, Math.round(acmeProduct.unitPrice * 3 * 100) / 100);
  assert.equal(getOrder(acme, created.id).id, created.id);
  assert.throws(() => getOrder(globex, created.id), /No order/);
});

test("data matrix: every org x tool combination is scoped", () => {
  for (const id of [acme, globex]) {
    assert.ok(listOrders(id, { limit: 50 }).orders.every((o) => o.orgId === id.orgId));
    const s = salesSummary(id, "customer");
    assert.equal(s.orgId, id.orgId);
  }
});

test("query check passes real SQL and catches the planted bug (WHERE removed)", () => {
  assert.equal(findUnscopedQuery([SQL.listOrders, SQL.summaryByMonth, SQL.createOrder]), null);
  const planted = SQL.listOrders.replace("WHERE o.org_id = $1", "WHERE true");
  assert.equal(findUnscopedQuery([planted]), planted);
  const planted2 = "SELECT * FROM customers";
  assert.equal(findUnscopedQuery([planted2]), planted2);
});
