// Ten named business questions. Each is a FIXED parameterized query scoped to
// the caller's company (org_id = $1) — the model picks a question name, it
// never writes SQL. The in-memory implementations run the same logic over
// the normalized tables so demo mode answers identically.

import { DB, FLAT_ROWS } from "./sales-data.ts";
import { ToolError } from "./mcp.ts";

export interface Question { id: string; title: string; sql: string; run: (orgId: string) => unknown }

const money = (n: number) => Math.round(n * 100) / 100;
function orgItems(orgId: string) {
  const orderOrg = new Map(DB.orders.map((o) => [o.id, o]));
  return DB.orderItems.filter((i) => orderOrg.get(i.orderId)?.orgId === orgId)
    .map((i) => ({ ...i, order: orderOrg.get(i.orderId)! }));
}
function groupSum<T>(rows: T[], key: (r: T) => string, val: (r: T) => number): { key: string; total: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + val(r));
  return [...m.entries()].map(([k, total]) => ({ key: k, total: money(total) })).sort((a, b) => b.total - a.total);
}

export const QUESTIONS: Question[] = [
  { id: "monthly_revenue", title: "Revenue by month",
    sql: "SELECT date_trunc('month', o.order_date) AS month, SUM(oi.quantity*oi.unit_price) AS revenue FROM orders o JOIN order_items oi ON oi.order_id=o.id WHERE o.org_id=$1 GROUP BY 1 ORDER BY 1",
    run: (org) => groupSum(orgItems(org), (i) => i.order.orderDate.slice(0, 7), (i) => i.quantity * i.unitPrice).sort((a, b) => a.key.localeCompare(b.key)).map((r) => ({ month: r.key, revenue: r.total })) },
  { id: "top_products", title: "Top products by revenue",
    sql: "SELECT p.name, SUM(oi.quantity*oi.unit_price) AS revenue FROM products p JOIN order_items oi ON oi.product_id=p.id WHERE p.org_id=$1 GROUP BY p.name ORDER BY revenue DESC LIMIT 5",
    run: (org) => { const name = new Map(DB.products.map((p) => [p.id, p.name])); return groupSum(orgItems(org), (i) => name.get(i.productId)!, (i) => i.quantity * i.unitPrice).slice(0, 5).map((r) => ({ product: r.key, revenue: r.total })); } },
  { id: "best_customers", title: "Best customers by revenue",
    sql: "SELECT c.name, SUM(oi.quantity*oi.unit_price) AS revenue FROM customers c JOIN orders o ON o.customer_id=c.id JOIN order_items oi ON oi.order_id=o.id WHERE c.org_id=$1 GROUP BY c.name ORDER BY revenue DESC LIMIT 5",
    run: (org) => { const name = new Map(DB.customers.map((c) => [c.id, c.name])); return groupSum(orgItems(org), (i) => name.get(i.order.customerId)!, (i) => i.quantity * i.unitPrice).slice(0, 5).map((r) => ({ customer: r.key, revenue: r.total })); } },
  { id: "revenue_by_category", title: "Revenue by category",
    sql: "SELECT cat.name AS category, SUM(oi.quantity*oi.unit_price) AS revenue FROM categories cat JOIN products p ON p.category_id=cat.id JOIN order_items oi ON oi.product_id=p.id WHERE cat.org_id=$1 GROUP BY cat.name ORDER BY revenue DESC",
    run: (org) => { const cat = new Map(DB.categories.map((c) => [c.id, c.name])); const prod = new Map(DB.products.map((p) => [p.id, p])); return groupSum(orgItems(org), (i) => cat.get(prod.get(i.productId)!.categoryId)!, (i) => i.quantity * i.unitPrice).map((r) => ({ category: r.key, revenue: r.total })); } },
  { id: "revenue_by_city", title: "Revenue by customer city",
    sql: "SELECT c.city, SUM(oi.quantity*oi.unit_price) AS revenue FROM customers c JOIN orders o ON o.customer_id=c.id JOIN order_items oi ON oi.order_id=o.id WHERE c.org_id=$1 GROUP BY c.city ORDER BY revenue DESC",
    run: (org) => { const city = new Map(DB.customers.map((c) => [c.id, c.city])); return groupSum(orgItems(org), (i) => city.get(i.order.customerId)!, (i) => i.quantity * i.unitPrice).map((r) => ({ city: r.key, revenue: r.total })); } },
  { id: "order_count_by_month", title: "Orders per month",
    sql: "SELECT date_trunc('month', order_date) AS month, COUNT(*) AS orders FROM orders WHERE org_id=$1 GROUP BY 1 ORDER BY 1",
    run: (org) => groupSum(DB.orders.filter((o) => o.orgId === org), (o) => o.orderDate.slice(0, 7), () => 1).sort((a, b) => a.key.localeCompare(b.key)).map((r) => ({ month: r.key, orders: r.total })) },
  { id: "average_order_value", title: "Average order value",
    sql: "SELECT AVG(t.total) AS average_order_value FROM (SELECT o.id, SUM(oi.quantity*oi.unit_price) AS total FROM orders o JOIN order_items oi ON oi.order_id=o.id WHERE o.org_id=$1 GROUP BY o.id) t",
    run: (org) => { const per = groupSum(orgItems(org), (i) => i.orderId, (i) => i.quantity * i.unitPrice); return { averageOrderValue: money(per.reduce((s, r) => s + r.total, 0) / Math.max(1, per.length)), orders: per.length }; } },
  { id: "units_sold_by_product", title: "Units sold by product",
    sql: "SELECT p.name, SUM(oi.quantity) AS units FROM products p JOIN order_items oi ON oi.product_id=p.id WHERE p.org_id=$1 GROUP BY p.name ORDER BY units DESC",
    run: (org) => { const name = new Map(DB.products.map((p) => [p.id, p.name])); return groupSum(orgItems(org), (i) => name.get(i.productId)!, (i) => i.quantity).map((r) => ({ product: r.key, units: r.total })); } },
  { id: "repeat_customers", title: "Customers with more than 6 orders",
    sql: "SELECT c.name, COUNT(*) AS orders FROM customers c JOIN orders o ON o.customer_id=c.id WHERE c.org_id=$1 GROUP BY c.name HAVING COUNT(*) > 6 ORDER BY orders DESC",
    run: (org) => { const name = new Map(DB.customers.map((c) => [c.id, c.name])); return groupSum(DB.orders.filter((o) => o.orgId === org), (o) => name.get(o.customerId)!, () => 1).filter((r) => r.total > 6).map((r) => ({ customer: r.key, orders: r.total })); } },
  { id: "total_revenue", title: "Total revenue and order count",
    sql: "SELECT SUM(oi.quantity*oi.unit_price) AS revenue, COUNT(DISTINCT o.id) AS orders FROM orders o JOIN order_items oi ON oi.order_id=o.id WHERE o.org_id=$1",
    run: (org) => { const items = orgItems(org); return { revenue: money(items.reduce((s, i) => s + i.quantity * i.unitPrice, 0)), orders: new Set(items.map((i) => i.orderId)).size }; } },
];

export function getQuestion(id: string): Question {
  const q = QUESTIONS.find((x) => x.id === id);
  if (!q) throw new ToolError(`Unknown question "${id}". Valid: ${QUESTIONS.map((x) => x.id).join(", ")}`);
  return q;
}

export const SCHEMA = {
  design: "3NF: every non-key attribute depends on the key, the whole key, and nothing but the key.",
  tables: [
    { name: "organizations", columns: ["id PK", "name"], note: "One row per company (tenant)." },
    { name: "customers", columns: ["id PK", "org_id FK", "name", "city", "email"], note: "Customer facts stored once (flat file repeated them per line)." },
    { name: "categories", columns: ["id PK", "org_id FK", "name", "UNIQUE(org_id,name)"], note: "Category name no longer transitively stored on every product row." },
    { name: "products", columns: ["id PK", "org_id FK", "name", "category_id FK", "unit_price"], note: "Current catalogue price; order_items keeps the price actually charged." },
    { name: "orders", columns: ["id PK", "org_id FK", "customer_id FK", "order_date"], note: "Order header facts only." },
    { name: "order_items", columns: ["order_id FK", "product_id FK", "quantity", "unit_price", "PK(order_id,product_id)"], note: "Line facts; composite key is why 2NF matters." },
    { name: "staging.sales_flat", columns: ["org_id", "order_id", "order_date", "customer_*", "product_*", "category", "unit_price", "quantity"], note: "The raw spreadsheet, kept for compare_designs." },
  ],
};

/** Run the same question on flat vs normalized, then demonstrate the three
 *  classic anomalies on copies of the flat data. */
export function compareDesigns(orgId: string, questionId: string): unknown {
  const q = getQuestion(questionId);
  const normalizedAnswer = q.run(orgId);
  const flat = FLAT_ROWS.filter((r) => r.orgId === orgId);
  const flatRevenue = money(flat.reduce((s, r) => s + r.quantity * r.unitPrice, 0));
  const product = flat[0];
  const rowsForProduct = flat.filter((r) => r.productId === product.productId).length;
  const customer = flat[0];
  const rowsForCustomer = flat.filter((r) => r.customerId === customer.customerId).length;
  return {
    question: q.id, orgId,
    normalizedAnswer,
    flatTableCheck: { rows: flat.length, totalRevenueFromFlat: flatRevenue, note: "Same revenue either way today — the difference is what breaks when data changes." },
    anomalies: {
      update: `Changing ${product.productName}'s price in the flat table means editing ${rowsForProduct} rows; miss one and two prices exist for one product. Normalized: 1 row in products.`,
      insert: "A new customer with no order yet cannot be stored in the flat table (every row needs an order). Normalized: 1 row in customers.",
      delete: `Deleting ${customer.customerName}'s last order row in the flat table (${rowsForCustomer} rows carry their name/city/email) erases the customer. Normalized: orders go, the customer row stays.`,
    },
  };
}
