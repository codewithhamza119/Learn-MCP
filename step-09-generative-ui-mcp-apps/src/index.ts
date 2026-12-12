// Step 09 — Generative UI with MCP Apps.
//
// Stockroom's ask: staff find long text tables hard to read in a chat, so
// this server returns real screens — an orders table, a sales chart and an
// order-entry form — that render inside Claude and ChatGPT. The model picks
// which fixed screen fits the request from the tool descriptions; each tool
// points at its ui:// resource through _meta.ui.resourceUri, and every tool
// ALSO returns a text summary + structuredContent, so a client that renders
// no widgets still gets the full answer ("a text answer behind every
// screen").
//
// Widgets are self-contained HTML bundles (src/widgets/*.entry.ts, built by
// scripts/build-widgets.mjs) served as ui:// resources with the standard
// @modelcontextprotocol/ext-apps APIs only — nothing Claude- or
// ChatGPT-specific. The order form calls create_order back through the host
// (app.callServerTool), so the call runs as the same user and is re-checked
// here on the server; hiding a tool from the model is never the protection.
//
// Data: a seeded in-memory demo sales dataset for one fictional company.
// Honest scope: this standalone build has no sign-in yet (step 04) and no
// Neon database (steps 05/06), so there is exactly one demo company and no
// tenant-isolation claim is made. Orders created in the form live in isolate
// memory only.

import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import ordersTableHtml from "./widgets/dist/orders-table.html";
import salesChartHtml from "./widgets/dist/sales-chart.html";
import orderFormHtml from "./widgets/dist/order-form.html";

const SERVER_NAME = "learn-mcp-step-09";
const SERVER_VERSION = "1.0.0";
const COMPANY = "Acme Distributors (demo company)";

export interface Product {
  sku: string;
  name: string;
  category: string;
  price: number;
}

export interface Order {
  id: string;
  customer: string;
  sku: string;
  product: string;
  category: string;
  qty: number;
  unitPrice: number;
  total: number;
  status: "pending" | "confirmed" | "shipped" | "delivered" | "cancelled";
  date: string; // YYYY-MM-DD
}

const PRODUCTS: Product[] = [
  { sku: "SKU-LAP-001", name: "Lenovo ThinkPad X1 Carbon", category: "Laptops", price: 1450 },
  { sku: "SKU-MOB-002", name: "Samsung Galaxy A55", category: "Mobiles", price: 420 },
  { sku: "SKU-TAB-003", name: "Apple iPad 11-inch", category: "Tablets", price: 650 },
  { sku: "SKU-AUD-004", name: "Sony WH-1000XM5 Headphones", category: "Audio", price: 330 },
  { sku: "SKU-WAT-005", name: "Garmin Venu 3 Smartwatch", category: "Smartwatches", price: 450 },
  { sku: "SKU-NET-006", name: "TP-Link Archer AX73 Router", category: "Networking", price: 130 },
  { sku: "SKU-GAM-007", name: "Sony DualSense Controller", category: "Gaming", price: 75 },
  { sku: "SKU-ACC-008", name: "Logitech MX Master 3S Mouse", category: "Accessories", price: 99 },
];

const SEED_ORDERS: Order[] = [
  { id: "ORD-1001", customer: "City Electronics Lahore", sku: "SKU-MOB-002", product: "Samsung Galaxy A55", category: "Mobiles", qty: 40, unitPrice: 420, total: 16800, status: "delivered", date: "2026-07-06" },
  { id: "ORD-1002", customer: "TechHub Karachi", sku: "SKU-LAP-001", product: "Lenovo ThinkPad X1 Carbon", category: "Laptops", qty: 12, unitPrice: 1450, total: 17400, status: "delivered", date: "2026-07-18" },
  { id: "ORD-1003", customer: "Gadget Point Islamabad", sku: "SKU-AUD-004", product: "Sony WH-1000XM5 Headphones", category: "Audio", qty: 60, unitPrice: 330, total: 19800, status: "delivered", date: "2026-08-03" },
  { id: "ORD-1004", customer: "City Electronics Lahore", sku: "SKU-TAB-003", product: "Apple iPad 11-inch", category: "Tablets", qty: 25, unitPrice: 650, total: 16250, status: "delivered", date: "2026-08-21" },
  { id: "ORD-1005", customer: "Mobile World Faisalabad", sku: "SKU-MOB-002", product: "Samsung Galaxy A55", category: "Mobiles", qty: 55, unitPrice: 420, total: 23100, status: "delivered", date: "2026-09-02" },
  { id: "ORD-1006", customer: "TechHub Karachi", sku: "SKU-NET-006", product: "TP-Link Archer AX73 Router", category: "Networking", qty: 80, unitPrice: 130, total: 10400, status: "delivered", date: "2026-09-15" },
  { id: "ORD-1007", customer: "GameZone Rawalpindi", sku: "SKU-GAM-007", product: "Sony DualSense Controller", category: "Gaming", qty: 120, unitPrice: 75, total: 9000, status: "delivered", date: "2026-09-28" },
  { id: "ORD-1008", customer: "Office Mart Multan", sku: "SKU-ACC-008", product: "Logitech MX Master 3S Mouse", category: "Accessories", qty: 90, unitPrice: 99, total: 8910, status: "delivered", date: "2026-10-07" },
  { id: "ORD-1009", customer: "City Electronics Lahore", sku: "SKU-WAT-005", product: "Garmin Venu 3 Smartwatch", category: "Smartwatches", qty: 35, unitPrice: 450, total: 15750, status: "shipped", date: "2026-10-19" },
  { id: "ORD-1010", customer: "TechHub Karachi", sku: "SKU-LAP-001", product: "Lenovo ThinkPad X1 Carbon", category: "Laptops", qty: 18, unitPrice: 1450, total: 26100, status: "shipped", date: "2026-11-04" },
  { id: "ORD-1011", customer: "Gadget Point Islamabad", sku: "SKU-MOB-002", product: "Samsung Galaxy A55", category: "Mobiles", qty: 70, unitPrice: 420, total: 29400, status: "confirmed", date: "2026-11-16" },
  { id: "ORD-1012", customer: "Mobile World Faisalabad", sku: "SKU-AUD-004", product: "Sony WH-1000XM5 Headphones", category: "Audio", qty: 45, unitPrice: 330, total: 14850, status: "confirmed", date: "2026-11-27" },
  { id: "ORD-1013", customer: "City Electronics Lahore", sku: "SKU-TAB-003", product: "Apple iPad 11-inch", category: "Tablets", qty: 30, unitPrice: 650, total: 19500, status: "pending", date: "2026-12-05" },
  { id: "ORD-1014", customer: "GameZone Rawalpindi", sku: "SKU-GAM-007", product: "Sony DualSense Controller", category: "Gaming", qty: 150, unitPrice: 75, total: 11250, status: "pending", date: "2026-12-09" },
];

// In-memory demo store (isolate lifetime only — see header).
const orders: Order[] = SEED_ORDERS.map((o) => ({ ...o }));
let orderCounter = 1014;

const money = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

function orderLine(o: Order): string {
  return `${o.id} · ${o.date} · ${o.customer} · ${o.product} ×${o.qty} · ${money(o.total)} · ${o.status}`;
}

export function buildServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {}, resources: {} } },
  );

  // -- Orders table widget ---------------------------------------------------
  registerAppTool(
    server,
    "list_orders",
    {
      title: "Orders Table",
      description:
        "Show recent customer orders as an interactive table widget (order id, date, customer, product, quantity, total, status). Use when the user asks to SEE or LIST orders, e.g. 'show me last month's orders' or 'which orders are pending?'. For totals and trends over time use get_sales_summary instead; to place a new order use show_order_form.",
      inputSchema: {
        status: z
          .enum(["pending", "confirmed", "shipped", "delivered", "cancelled"])
          .optional()
          .describe("Only orders with this status"),
        limit: z.number().int().min(1).max(100).optional().describe("Max orders to show (default 25)"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: "ui://stockroom/orders-table.html" } },
    },
    async ({ status, limit }) => {
      const rows = orders
        .filter((o) => !status || o.status === status)
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, limit ?? 25);
      const totalValue = round2(rows.reduce((s, o) => s + o.total, 0));
      return {
        content: [
          {
            type: "text" as const,
            text:
              `${rows.length} order(s)${status ? ` with status '${status}'` : ""} for ${COMPANY}, total ${money(totalValue)}:\n` +
              rows.map(orderLine).join("\n"),
          },
        ],
        structuredContent: { company: COMPANY, status: status ?? "all", total: rows.length, totalValue, orders: rows },
      };
    },
  );

  // -- Sales chart widget ------------------------------------------------------
  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Sales Chart",
      description:
        "Show sales as a chart widget: revenue aggregated on the server by month (default) or by product category, with total revenue, order count and average order value. Use when the user asks how sales are doing, for a trend, a chart, or totals over a period — e.g. 'show me a sales chart' or 'how did we do last quarter?'. To see individual orders use list_orders instead.",
      inputSchema: {
        group_by: z
          .enum(["month", "category"])
          .optional()
          .describe("Aggregate by month (default) or by product category"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: "ui://stockroom/sales-chart.html" } },
    },
    async ({ group_by }) => {
      const groupBy = group_by ?? "month";
      // Aggregate on the server: the widget receives chart-sized data, never
      // every raw order (payload shaping).
      const buckets = new Map<string, { label: string; revenue: number; orders: number; units: number }>();
      for (const o of orders) {
        if (o.status === "cancelled") continue;
        const label = groupBy === "month" ? o.date.slice(0, 7) : o.category;
        const b = buckets.get(label) ?? { label, revenue: 0, orders: 0, units: 0 };
        b.revenue = round2(b.revenue + o.total);
        b.orders += 1;
        b.units += o.qty;
        buckets.set(label, b);
      }
      const series = [...buckets.values()].sort((a, b) =>
        groupBy === "month" ? a.label.localeCompare(b.label) : b.revenue - a.revenue,
      );
      const totalRevenue = round2(series.reduce((s, b) => s + b.revenue, 0));
      const orderCount = series.reduce((s, b) => s + b.orders, 0);
      const avgOrderValue = orderCount ? round2(totalRevenue / orderCount) : 0;
      return {
        content: [
          {
            type: "text" as const,
            text:
              `Sales summary for ${COMPANY} by ${groupBy}: total revenue ${money(totalRevenue)} across ${orderCount} orders (average order ${money(avgOrderValue)}).\n` +
              series.map((b) => `- ${b.label}: ${money(b.revenue)} (${b.orders} orders, ${b.units} units)`).join("\n"),
          },
        ],
        structuredContent: { company: COMPANY, groupBy, series, totalRevenue, orderCount, avgOrderValue },
      };
    },
  );

  // -- Order form widget -------------------------------------------------------
  registerAppTool(
    server,
    "show_order_form",
    {
      title: "New Order Form",
      description:
        "Open the order-entry form widget so the user can place a new customer order by picking a product and quantity. Use when the user wants to CREATE or PLACE an order, e.g. 'I want to order 20 phones' or 'open the order form'. Optionally prefill a product by SKU. The form submits through the create_order tool.",
      inputSchema: {
        sku: z.string().trim().min(1).max(64).optional().describe("Optional product SKU to preselect"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: "ui://stockroom/order-form.html" } },
    },
    async ({ sku }) => {
      const preselected = sku ? PRODUCTS.find((p) => p.sku === sku) : undefined;
      return {
        content: [
          {
            type: "text" as const,
            text: `Order form for ${COMPANY}. Products: ${PRODUCTS.map((p) => `${p.sku} ${p.name} (${money(p.price)})`).join("; ")}.${preselected ? ` Preselected: ${preselected.name}.` : ""} Pick a product and quantity in the form, or tell me the customer, SKU and quantity and I will call create_order.`,
          },
        ],
        structuredContent: { company: COMPANY, products: PRODUCTS, preselectedSku: preselected?.sku ?? null },
      };
    },
  );

  // Called by the order-form widget through the host, and directly by the
  // model. Every check runs here on the server, whoever sent the call.
  server.registerTool(
    "create_order",
    {
      title: "Create Order",
      description:
        "Create a new customer order for a product SKU and quantity. The order-entry form widget calls this on submit; the model may also call it when the user gives customer, SKU and quantity in chat. Confirm the details with the user before creating an order they did not clearly ask for.",
      inputSchema: {
        customer: z.string().trim().min(1).max(120).describe("Customer name"),
        sku: z.string().trim().min(1).max(64).describe("Product SKU, e.g. 'SKU-MOB-002'"),
        qty: z.number().int().min(1).max(100000).describe("Quantity to order"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer, sku, qty }) => {
      const product = PRODUCTS.find((p) => p.sku === sku);
      if (!product) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Unknown SKU '${sku}'. Valid SKUs: ${PRODUCTS.map((p) => p.sku).join(", ")}.`,
            },
          ],
          isError: true as const,
        };
      }
      orderCounter += 1;
      const order: Order = {
        id: `ORD-${orderCounter}`,
        customer,
        sku: product.sku,
        product: product.name,
        category: product.category,
        qty,
        unitPrice: product.price,
        total: round2(product.price * qty),
        status: "pending",
        date: new Date().toISOString().slice(0, 10),
      };
      orders.push(order);
      return {
        content: [
          {
            type: "text" as const,
            text: `Order created: ${orderLine(order)}. It now appears in list_orders with status 'pending'.`,
          },
        ],
        structuredContent: { order },
      };
    },
  );

  // -- MCP App UI resources ----------------------------------------------------
  const uiResources: [string, string, string][] = [
    ["Orders Table", "ui://stockroom/orders-table.html", ordersTableHtml],
    ["Sales Chart", "ui://stockroom/sales-chart.html", salesChartHtml],
    ["New Order Form", "ui://stockroom/order-form.html", orderFormHtml],
  ];
  for (const [name, uri, html] of uiResources) {
    registerAppResource(server, name, uri, {}, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
    }));
  }

  return server;
}

const handler = createMcpHandler(() => buildServer());

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: SERVER_NAME, version: SERVER_VERSION });
    }
    if (url.pathname === "/") {
      return Response.json({
        service: SERVER_NAME,
        version: SERVER_VERSION,
        mcp: "/mcp",
        tools: ["list_orders", "get_sales_summary", "show_order_form", "create_order"],
        widgets: [
          "ui://stockroom/orders-table.html",
          "ui://stockroom/sales-chart.html",
          "ui://stockroom/order-form.html",
        ],
      });
    }
    if (url.pathname !== "/mcp") {
      return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    }
    return handler.fetch(request);
  },
};
