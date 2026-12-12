// Production data tools (step 06): cursor-paginated list_orders, grouped
// get_sales_summary, validated transactional create_order. Every operation
// is scoped to the caller's org; the SQL twins (used when DATABASE_URL /
// Hyperdrive is configured) carry org_id = $1 AND run under forced RLS with
// app.tenant_id set per transaction (db/migrations/002_rls.sql) — belt and
// braces: a forgotten WHERE still cannot leak another company's rows.

import { DB } from "./sales-data.ts";
import { ToolError } from "./mcp.ts";
import type { Identity } from "./identity.ts";

export interface OrderView { id: string; orgId: string; customerId: string; customerName: string; orderDate: string; items: { productId: string; productName: string; quantity: number; unitPrice: number }[]; total: number }

// Mutable copy so create_order is real in demo mode (isolate lifetime only;
// Neon is the durable store — see NOTES.md).
export const state = {
  orders: DB.orders.map((o) => ({ ...o })),
  orderItems: DB.orderItems.map((i) => ({ ...i })),
  customers: DB.customers.map((c) => ({ ...c })),
  products: DB.products.map((p) => ({ ...p })),
  categories: DB.categories.map((c) => ({ ...c })),
};

const money = (n: number) => Math.round(n * 100) / 100;

export function orderView(orderId: string): OrderView | null {
  const o = state.orders.find((x) => x.id === orderId);
  if (!o) return null;
  const cust = state.customers.find((c) => c.id === o.customerId);
  const items = state.orderItems.filter((i) => i.orderId === o.id).map((i) => ({
    productId: i.productId,
    productName: state.products.find((p) => p.id === i.productId)?.name ?? i.productId,
    quantity: i.quantity, unitPrice: i.unitPrice,
  }));
  return { id: o.id, orgId: o.orgId, customerId: o.customerId, customerName: cust?.name ?? o.customerId, orderDate: o.orderDate, items, total: money(items.reduce((s, i) => s + i.quantity * i.unitPrice, 0)) };
}

// Cursor = base64url("orderDate|orderId") of the last row served. Keyset
// pagination: stable under inserts, no OFFSET scan, no skipped/duplicated
// rows when a new order lands mid-paging.
export function encodeCursor(orderDate: string, id: string): string {
  return btoa(`${orderDate}|${id}`).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeCursor(cursor: string): { orderDate: string; id: string } {
  try {
    const raw = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
    const [orderDate, id] = raw.split("|");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate) || !id) throw new Error("bad");
    return { orderDate, id };
  } catch { throw new ToolError("Invalid cursor. Pass the nextCursor from the previous page unchanged."); }
}

export interface ListFilters { customerId?: string; from?: string; to?: string; minTotal?: number; limit?: number; cursor?: string }

export function listOrders(identity: Identity, f: ListFilters): { orders: OrderView[]; nextCursor: string | null; orgId: string } {
  const limit = Math.min(50, Math.max(1, Math.floor(f.limit ?? 10)));
  if (f.from && !/^\d{4}-\d{2}-\d{2}$/.test(f.from)) throw new ToolError("from must be YYYY-MM-DD.");
  if (f.to && !/^\d{4}-\d{2}-\d{2}$/.test(f.to)) throw new ToolError("to must be YYYY-MM-DD.");
  let views = state.orders.filter((o) => o.orgId === identity.orgId).map((o) => orderView(o.id)!);
  if (f.customerId) views = views.filter((v) => v.customerId === f.customerId);
  if (f.from) views = views.filter((v) => v.orderDate >= f.from!);
  if (f.to) views = views.filter((v) => v.orderDate <= f.to!);
  if (f.minTotal !== undefined) views = views.filter((v) => v.total >= f.minTotal!);
  views.sort((a, b) => a.orderDate.localeCompare(b.orderDate) || a.id.localeCompare(b.id));
  if (f.cursor) {
    const c = decodeCursor(f.cursor);
    views = views.filter((v) => v.orderDate > c.orderDate || (v.orderDate === c.orderDate && v.id > c.id));
  }
  const page = views.slice(0, limit);
  const last = page[page.length - 1];
  return { orders: page, nextCursor: views.length > limit && last ? encodeCursor(last.orderDate, last.id) : null, orgId: identity.orgId };
}

export function getOrder(identity: Identity, orderId: string): OrderView {
  const view = orderView(orderId);
  // Same message whether the order belongs to another company or does not
  // exist: existence of other tenants' data is not leaked.
  if (!view || view.orgId !== identity.orgId) throw new ToolError(`No order ${orderId} in your company.`);
  return view;
}

export type SummaryGroup = "month" | "product" | "customer";
export function salesSummary(identity: Identity, groupBy: SummaryGroup): { groupBy: SummaryGroup; orgId: string; rows: { key: string; revenue: number; orders: number }[] } {
  const views = state.orders.filter((o) => o.orgId === identity.orgId).map((o) => orderView(o.id)!);
  const m = new Map<string, { revenue: number; orders: Set<string> }>();
  const add = (key: string, revenue: number, orderId: string) => {
    const e = m.get(key) ?? { revenue: 0, orders: new Set<string>() };
    e.revenue += revenue; e.orders.add(orderId); m.set(key, e);
  };
  for (const v of views) {
    if (groupBy === "month") add(v.orderDate.slice(0, 7), v.total, v.id);
    else if (groupBy === "customer") add(v.customerName, v.total, v.id);
    else for (const i of v.items) add(i.productName, i.quantity * i.unitPrice, v.id);
  }
  const rows = [...m.entries()].map(([key, e]) => ({ key, revenue: money(e.revenue), orders: e.orders.size }))
    .sort((a, b) => groupBy === "month" ? a.key.localeCompare(b.key) : b.revenue - a.revenue);
  return { groupBy, orgId: identity.orgId, rows };
}

export interface CreateOrderInput { customerId: string; items: { productId: string; quantity: number }[]; orderDate?: string }

/** Transactional create: validate EVERYTHING against the caller's company
 *  first, then commit order+items together. Any failure leaves no partial
 *  order (the SQL twin is one CTE statement — atomic in Postgres). */
export function createOrder(identity: Identity, input: CreateOrderInput): OrderView {
  const customer = state.customers.find((c) => c.id === input.customerId && c.orgId === identity.orgId);
  if (!customer) throw new ToolError(`Customer ${input.customerId} is not in your company. Nothing was created.`);
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 20) throw new ToolError("items must contain 1-20 lines. Nothing was created.");
  const seen = new Set<string>();
  const lines = input.items.map((line) => {
    if (seen.has(line.productId)) throw new ToolError(`Product ${line.productId} appears twice; combine the quantities. Nothing was created.`);
    seen.add(line.productId);
    const product = state.products.find((p) => p.id === line.productId && p.orgId === identity.orgId);
    if (!product) throw new ToolError(`Product ${line.productId} is not in your company. Nothing was created.`);
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 100000) throw new ToolError(`Quantity for ${line.productId} must be a whole number 1-100000. Nothing was created.`);
    return { product, quantity: line.quantity };
  });
  const orderDate = input.orderDate ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate)) throw new ToolError("orderDate must be YYYY-MM-DD. Nothing was created.");
  // Commit point: all validation passed, writes cannot fail from here.
  const id = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  state.orders.push({ id, orgId: identity.orgId, customerId: customer.id, orderDate });
  for (const l of lines) state.orderItems.push({ orderId: id, productId: l.product.id, quantity: l.quantity, unitPrice: l.product.unitPrice });
  return orderView(id)!;
}

// SQL twins for Neon/Hyperdrive. $1 is always the tenant; RLS (app.tenant_id)
// is the second lock. Kept as data so the query check can scan them.
export const SQL = {
  listOrders: `SELECT o.id, o.order_date, o.customer_id, SUM(oi.quantity*oi.unit_price) AS total
    FROM orders o JOIN order_items oi ON oi.order_id = o.id
    WHERE o.org_id = $1 AND ($2::date IS NULL OR o.order_date >= $2) AND ($3::date IS NULL OR o.order_date <= $3)
      AND ($4::text IS NULL OR (o.order_date, o.id) > ($4::date, $5::text))
    GROUP BY o.id ORDER BY o.order_date, o.id LIMIT $6`,
  summaryByMonth: `SELECT date_trunc('month', o.order_date) AS key, SUM(oi.quantity*oi.unit_price) AS revenue, COUNT(DISTINCT o.id) AS orders
    FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.org_id = $1 GROUP BY 1 ORDER BY 1`,
  // One statement = one transaction: order + items commit or roll back together.
  createOrder: `WITH new_order AS (
      INSERT INTO orders (id, org_id, customer_id, order_date)
      SELECT $2, $1, c.id, $3 FROM customers c WHERE c.id = $4 AND c.org_id = $1
      RETURNING id)
    INSERT INTO order_items (order_id, product_id, quantity, unit_price)
    SELECT no.id, p.id, lines.quantity, p.unit_price
    FROM new_order no
    JOIN jsonb_to_recordset($5::jsonb) AS lines(product_id text, quantity int) ON true
    JOIN products p ON p.id = lines.product_id AND p.org_id = $1
    RETURNING order_id`,
  setTenant: `SELECT set_config('app.tenant_id', $1, true)`,
};
