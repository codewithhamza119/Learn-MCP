// Step 19 — Generative UI: an intent-driven sales dashboard.
//
// Stockroom's north star: a manager asks in plain language — "how did we do
// last quarter?", "show me the sales forecast", "who are our top
// customers?" — and the model chooses and fills the right screen. There is
// no menu to learn; the interface comes out of the request.
//
// How it stays safe (book lesson 20.10, "approved parts" screens): the model
// does NOT write HTML. It picks an INTENT, and the server composes the
// dashboard from a small library of approved sections — KPI cards, a bar
// chart, a table, a report — validated against a Zod schema before anything
// is returned. Anything outside the approved section types cannot be
// composed; the text summary behind every screen still answers in clients
// that render no widgets.
//
// Intents -> compositions:
//   overview        KPIs + monthly chart + recent orders table
//   last_quarter    KPIs + monthly chart + report (best month, growth)
//   forecast        KPIs + forecast chart (trend estimate) + report
//   top_customers   KPIs + customer table + customer chart
//   top_products    KPIs + product table + category chart
//   category_mix    KPIs + category chart + category table
//   pending_orders  KPIs + pending/confirmed orders table + report
//
// Data: seeded in-memory demo sales dataset for one fictional company.
// Honest scope: this standalone build has no sign-in (step 04), no Neon
// (steps 05/06), no Durable Object draft / queue / Workflow feeds — those
// sources are named in NOTES.md as the production wiring, not faked here.
// The forecast is a plain linear-trend estimate and is labelled as such.

import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import dashboardHtml from "./widgets/dist/dashboard.html";

const SERVER_NAME = "learn-mcp-step-19";
const SERVER_VERSION = "1.0.0";
const COMPANY = "Acme Distributors (demo company)";

export interface Order {
  id: string;
  customer: string;
  sku: string;
  product: string;
  category: string;
  qty: number;
  total: number;
  status: "pending" | "confirmed" | "shipped" | "delivered" | "cancelled";
  date: string; // YYYY-MM-DD
}

const ORDERS: Order[] = [
  { id: "ORD-1001", customer: "City Electronics Lahore", sku: "SKU-MOB-002", product: "Samsung Galaxy A55", category: "Mobiles", qty: 40, total: 16800, status: "delivered", date: "2026-07-06" },
  { id: "ORD-1002", customer: "TechHub Karachi", sku: "SKU-LAP-001", product: "Lenovo ThinkPad X1 Carbon", category: "Laptops", qty: 12, total: 17400, status: "delivered", date: "2026-07-18" },
  { id: "ORD-1003", customer: "Gadget Point Islamabad", sku: "SKU-AUD-004", product: "Sony WH-1000XM5 Headphones", category: "Audio", qty: 60, total: 19800, status: "delivered", date: "2026-08-03" },
  { id: "ORD-1004", customer: "City Electronics Lahore", sku: "SKU-TAB-003", product: "Apple iPad 11-inch", category: "Tablets", qty: 25, total: 16250, status: "delivered", date: "2026-08-21" },
  { id: "ORD-1005", customer: "Mobile World Faisalabad", sku: "SKU-MOB-002", product: "Samsung Galaxy A55", category: "Mobiles", qty: 55, total: 23100, status: "delivered", date: "2026-09-02" },
  { id: "ORD-1006", customer: "TechHub Karachi", sku: "SKU-NET-006", product: "TP-Link Archer AX73 Router", category: "Networking", qty: 80, total: 10400, status: "delivered", date: "2026-09-15" },
  { id: "ORD-1007", customer: "GameZone Rawalpindi", sku: "SKU-GAM-007", product: "Sony DualSense Controller", category: "Gaming", qty: 120, total: 9000, status: "delivered", date: "2026-09-28" },
  { id: "ORD-1008", customer: "Office Mart Multan", sku: "SKU-ACC-008", product: "Logitech MX Master 3S Mouse", category: "Accessories", qty: 90, total: 8910, status: "delivered", date: "2026-10-07" },
  { id: "ORD-1009", customer: "City Electronics Lahore", sku: "SKU-WAT-005", product: "Garmin Venu 3 Smartwatch", category: "Smartwatches", qty: 35, total: 15750, status: "delivered", date: "2026-10-19" },
  { id: "ORD-1010", customer: "TechHub Karachi", sku: "SKU-LAP-001", product: "Lenovo ThinkPad X1 Carbon", category: "Laptops", qty: 18, total: 26100, status: "shipped", date: "2026-11-04" },
  { id: "ORD-1011", customer: "Gadget Point Islamabad", sku: "SKU-MOB-002", product: "Samsung Galaxy A55", category: "Mobiles", qty: 70, total: 29400, status: "delivered", date: "2026-11-16" },
  { id: "ORD-1012", customer: "Mobile World Faisalabad", sku: "SKU-AUD-004", product: "Sony WH-1000XM5 Headphones", category: "Audio", qty: 45, total: 14850, status: "confirmed", date: "2026-11-27" },
  { id: "ORD-1013", customer: "City Electronics Lahore", sku: "SKU-TAB-003", product: "Apple iPad 11-inch", category: "Tablets", qty: 30, total: 19500, status: "pending", date: "2026-12-05" },
  { id: "ORD-1014", customer: "GameZone Rawalpindi", sku: "SKU-GAM-007", product: "Sony DualSense Controller", category: "Gaming", qty: 150, total: 11250, status: "pending", date: "2026-12-09" },
  { id: "ORD-1015", customer: "TechHub Karachi", sku: "SKU-MOB-002", product: "Samsung Galaxy A55", category: "Mobiles", qty: 48, total: 20160, status: "confirmed", date: "2026-12-10" },
  { id: "ORD-1016", customer: "Office Mart Multan", sku: "SKU-LAP-001", product: "Lenovo ThinkPad X1 Carbon", category: "Laptops", qty: 8, total: 11600, status: "pending", date: "2026-12-11" },
];

const money = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const round2 = (n: number) => Math.round(n * 100) / 100;
const active = () => ORDERS.filter((o) => o.status !== "cancelled");

// -- Approved dashboard sections (the composable library) --------------------
// Only these four section types exist. The server validates every composed
// dashboard against this schema; the model can choose an intent but can
// never inject a new section type or raw HTML.
const KpiSection = z.object({
  type: z.literal("kpis"),
  title: z.string(),
  items: z.array(z.object({ label: z.string(), value: z.string() })).max(8),
});
const ChartSection = z.object({
  type: z.literal("chart"),
  title: z.string(),
  series: z
    .array(z.object({ label: z.string(), value: z.number(), note: z.string().optional() }))
    .max(24),
});
const TableSection = z.object({
  type: z.literal("table"),
  title: z.string(),
  columns: z.array(z.string()).max(8),
  rows: z.array(z.array(z.string())).max(50),
});
const ReportSection = z.object({
  type: z.literal("report"),
  title: z.string(),
  lines: z.array(z.string()).max(12),
});
export const DashboardSchema = z.object({
  intent: z.string(),
  title: z.string(),
  company: z.string(),
  sections: z.array(z.discriminatedUnion("type", [KpiSection, ChartSection, TableSection, ReportSection])).max(6),
});
export type Dashboard = z.infer<typeof DashboardSchema>;

export const INTENTS = [
  "overview",
  "last_quarter",
  "forecast",
  "top_customers",
  "top_products",
  "category_mix",
  "pending_orders",
] as const;
export type Intent = (typeof INTENTS)[number];

function monthlySeries(orders: Order[]) {
  const buckets = new Map<string, { label: string; revenue: number; orders: number }>();
  for (const o of orders) {
    const label = o.date.slice(0, 7);
    const b = buckets.get(label) ?? { label, revenue: 0, orders: 0 };
    b.revenue = round2(b.revenue + o.total);
    b.orders += 1;
    buckets.set(label, b);
  }
  return [...buckets.values()].sort((a, b) => a.label.localeCompare(b.label));
}

function groupSeries(orders: Order[], key: (o: Order) => string) {
  const buckets = new Map<string, { label: string; revenue: number; orders: number; units: number }>();
  for (const o of orders) {
    const label = key(o);
    const b = buckets.get(label) ?? { label, revenue: 0, orders: 0, units: 0 };
    b.revenue = round2(b.revenue + o.total);
    b.orders += 1;
    b.units += o.qty;
    buckets.set(label, b);
  }
  return [...buckets.values()].sort((a, b) => b.revenue - a.revenue);
}

function kpis(orders: Order[], extra: { label: string; value: string }[] = []) {
  const revenue = round2(orders.reduce((s, o) => s + o.total, 0));
  return {
    type: "kpis" as const,
    title: "Key numbers",
    items: [
      { label: "Revenue", value: money(revenue) },
      { label: "Orders", value: String(orders.length) },
      { label: "Average order", value: orders.length ? money(round2(revenue / orders.length)) : "$0" },
      { label: "Units sold", value: String(orders.reduce((s, o) => s + o.qty, 0)) },
      ...extra,
    ].slice(0, 8),
  };
}

/** Linear-trend forecast over complete months; clearly an estimate. */
export function forecastNextMonths(monthsAhead = 3) {
  const series = monthlySeries(active());
  // Drop the last (partial, current) month from the fit when we have enough.
  const fit = series.length > 3 ? series.slice(0, -1) : series;
  const n = fit.length;
  const xs = fit.map((_, i) => i);
  const ys = fit.map((b) => b.revenue);
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  const denom = xs.reduce((s, x) => s + (x - meanX) ** 2, 0) || 1;
  const slope = xs.reduce((s, x, i) => s + (x - meanX) * (ys[i] - meanY), 0) / denom;
  const intercept = meanY - slope * meanX;
  const lastLabel = series[series.length - 1]?.label ?? "2026-12";
  const [y, m] = lastLabel.split("-").map(Number);
  const forecast = Array.from({ length: monthsAhead }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 + i + 1, 1));
    const label = d.toISOString().slice(0, 7);
    const value = Math.max(0, round2(intercept + slope * (n + i)));
    return { label, revenue: value };
  });
  return { history: fit, forecast, slopePerMonth: round2(slope) };
}

export function composeDashboard(intent: Intent): Dashboard {
  const orders = active();
  let dashboard: Dashboard;

  switch (intent) {
    case "last_quarter": {
      // Last 3 complete-ish months present in the data.
      const months = monthlySeries(orders).slice(-3);
      const labels = new Set(months.map((m) => m.label));
      const scoped = orders.filter((o) => labels.has(o.date.slice(0, 7)));
      const best = [...months].sort((a, b) => b.revenue - a.revenue)[0];
      const first = months[0];
      const last = months[months.length - 1];
      const growth = first && last && first.revenue ? round2(((last.revenue - first.revenue) / first.revenue) * 100) : 0;
      dashboard = {
        intent,
        title: `Last quarter (${months.map((m) => m.label).join(" → ")})`,
        company: COMPANY,
        sections: [
          kpis(scoped),
          { type: "chart", title: "Revenue by month", series: months.map((m) => ({ label: m.label, value: m.revenue, note: `${m.orders} orders` })) },
          {
            type: "report",
            title: "What stands out",
            lines: [
              `Best month: ${best?.label} at ${money(best?.revenue ?? 0)}.`,
              `Revenue moved ${growth >= 0 ? "up" : "down"} ${Math.abs(growth)}% from ${first?.label} to ${last?.label}.`,
              `${scoped.filter((o) => o.status === "pending").length} order(s) from this period are still pending.`,
            ],
          },
        ],
      };
      break;
    }
    case "forecast": {
      const { history, forecast, slopePerMonth } = forecastNextMonths(3);
      dashboard = {
        intent,
        title: "Sales forecast (next 3 months, trend estimate)",
        company: COMPANY,
        sections: [
          kpis(orders, [{ label: "Trend / month", value: `${slopePerMonth >= 0 ? "+" : "−"}${money(Math.abs(slopePerMonth))}` }]),
          {
            type: "chart",
            title: "Monthly revenue: history + forecast",
            series: [
              ...history.map((h) => ({ label: h.label, value: h.revenue, note: "actual" })),
              ...forecast.map((f) => ({ label: f.label, value: f.revenue, note: "forecast" })),
            ],
          },
          {
            type: "report",
            title: "How to read this",
            lines: [
              "Forecast = straight-line trend fitted to complete months of demo data; it is an estimate, not a promise.",
              `Next month's estimate: ${money(forecast[0]?.revenue ?? 0)} (${forecast[0]?.label}).`,
              "Seasonality, promotions and stock-outs are not modelled — check pending orders before planning purchases.",
            ],
          },
        ],
      };
      break;
    }
    case "top_customers": {
      const customers = groupSeries(orders, (o) => o.customer);
      dashboard = {
        intent,
        title: "Top customers by revenue",
        company: COMPANY,
        sections: [
          kpis(orders, [{ label: "Customers", value: String(customers.length) }]),
          {
            type: "table",
            title: "Customers",
            columns: ["Customer", "Revenue", "Orders", "Units"],
            rows: customers.map((c) => [c.label, money(c.revenue), String(c.orders), String(c.units)]),
          },
          { type: "chart", title: "Revenue by customer", series: customers.map((c) => ({ label: c.label, value: c.revenue })) },
        ],
      };
      break;
    }
    case "top_products": {
      const products = groupSeries(orders, (o) => o.product);
      const categories = groupSeries(orders, (o) => o.category);
      dashboard = {
        intent,
        title: "Top products by revenue",
        company: COMPANY,
        sections: [
          kpis(orders, [{ label: "Products sold", value: String(products.length) }]),
          {
            type: "table",
            title: "Products",
            columns: ["Product", "Revenue", "Orders", "Units"],
            rows: products.map((p) => [p.label, money(p.revenue), String(p.orders), String(p.units)]),
          },
          { type: "chart", title: "Revenue by category", series: categories.map((c) => ({ label: c.label, value: c.revenue })) },
        ],
      };
      break;
    }
    case "category_mix": {
      const categories = groupSeries(orders, (o) => o.category);
      const total = categories.reduce((s, c) => s + c.revenue, 0) || 1;
      dashboard = {
        intent,
        title: "Category mix",
        company: COMPANY,
        sections: [
          kpis(orders, [{ label: "Categories", value: String(categories.length) }]),
          { type: "chart", title: "Revenue by category", series: categories.map((c) => ({ label: c.label, value: c.revenue, note: `${round2((c.revenue / total) * 100)}%` })) },
          {
            type: "table",
            title: "Categories",
            columns: ["Category", "Revenue", "Share", "Orders"],
            rows: categories.map((c) => [c.label, money(c.revenue), `${round2((c.revenue / total) * 100)}%`, String(c.orders)]),
          },
        ],
      };
      break;
    }
    case "pending_orders": {
      const open = orders
        .filter((o) => o.status === "pending" || o.status === "confirmed")
        .sort((a, b) => a.date.localeCompare(b.date));
      dashboard = {
        intent,
        title: "Open orders needing attention",
        company: COMPANY,
        sections: [
          kpis(open, [{ label: "Pending", value: String(open.filter((o) => o.status === "pending").length) }]),
          {
            type: "table",
            title: "Pending & confirmed orders",
            columns: ["Order", "Date", "Customer", "Product", "Qty", "Total", "Status"],
            rows: open.map((o) => [o.id, o.date, o.customer, o.product, String(o.qty), money(o.total), o.status]),
          },
          {
            type: "report",
            title: "Next actions",
            lines: [
              `${open.filter((o) => o.status === "pending").length} pending order(s) worth ${money(round2(open.filter((o) => o.status === "pending").reduce((s, o) => s + o.total, 0)))} await confirmation.`,
              "Confirm stock before promising delivery dates on pending orders.",
            ],
          },
        ],
      };
      break;
    }
    default: {
      const months = monthlySeries(orders);
      const recent = [...orders].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
      dashboard = {
        intent: "overview",
        title: "Sales overview",
        company: COMPANY,
        sections: [
          kpis(orders),
          { type: "chart", title: "Revenue by month", series: months.map((m) => ({ label: m.label, value: m.revenue, note: `${m.orders} orders` })) },
          {
            type: "table",
            title: "Recent orders",
            columns: ["Order", "Date", "Customer", "Product", "Total", "Status"],
            rows: recent.map((o) => [o.id, o.date, o.customer, o.product, money(o.total), o.status]),
          },
        ],
      };
    }
  }

  // Governance: only approved section types ever leave the server.
  return DashboardSchema.parse(dashboard);
}

function dashboardText(d: Dashboard): string {
  const lines = [`${d.title} — ${d.company}`];
  for (const s of d.sections) {
    if (s.type === "kpis") lines.push(s.items.map((i) => `${i.label}: ${i.value}`).join(" · "));
    if (s.type === "chart") lines.push(`${s.title}: ${s.series.map((b) => `${b.label} ${money(b.value)}${b.note ? ` (${b.note})` : ""}`).join(", ")}`);
    if (s.type === "table") lines.push(`${s.title} (${s.rows.length} rows): ${s.rows.slice(0, 5).map((r) => r.join(" | ")).join("; ")}${s.rows.length > 5 ? "; …" : ""}`);
    if (s.type === "report") lines.push(...s.lines);
  }
  return lines.join("\n");
}

const DASHBOARD_UI = "ui://stockroom/sales-dashboard.html";

export function buildServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {}, resources: {} } },
  );

  registerAppTool(
    server,
    "sales_dashboard",
    {
      title: "Sales Dashboard",
      description:
        "Show the intent-driven sales dashboard widget, composed from approved sections (KPI cards, chart, table, report) for the user's intent. Choose the intent from what the user asked: 'overview' for a general sales picture, 'last_quarter' for how the last quarter went, 'forecast' for future sales, 'top_customers' / 'top_products' for rankings, 'category_mix' for category share, 'pending_orders' for open orders needing attention. Use this whenever a manager asks a sales question that deserves a screen instead of a paragraph.",
      inputSchema: {
        intent: z
          .enum(INTENTS)
          .describe("What the user wants to see; pick the closest match to their question"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: DASHBOARD_UI } },
    },
    async ({ intent }) => {
      const dashboard = composeDashboard(intent);
      return {
        content: [{ type: "text" as const, text: dashboardText(dashboard) }],
        structuredContent: { dashboard },
      };
    },
  );

  registerAppTool(
    server,
    "get_sales_forecast",
    {
      title: "Sales Forecast",
      description:
        "Show the sales forecast dashboard: monthly revenue history plus a 3-month linear-trend estimate, clearly labelled as an estimate. Use when the user asks about future sales, expected revenue, or 'what will next quarter look like?'.",
      inputSchema: {
        months_ahead: z.number().int().min(1).max(6).optional().describe("Months to forecast (default 3)"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: DASHBOARD_UI } },
    },
    async ({ months_ahead }) => {
      const dashboard = composeDashboard("forecast");
      const { forecast, slopePerMonth } = forecastNextMonths(months_ahead ?? 3);
      return {
        content: [
          {
            type: "text" as const,
            text: `Sales forecast for ${COMPANY} (linear-trend estimate, ${slopePerMonth >= 0 ? "+" : "−"}${money(Math.abs(slopePerMonth))}/month): ${forecast.map((f) => `${f.label} ${money(f.revenue)}`).join(", ")}. Estimate only — seasonality is not modelled.`,
          },
        ],
        structuredContent: { dashboard, forecast, slopePerMonth },
      };
    },
  );

  registerAppTool(
    server,
    "top_customers",
    {
      title: "Top Customers",
      description:
        "Show the top-customers dashboard: customers ranked by revenue with order counts and units. Use when the user asks who the best/biggest customers are or where revenue concentrates.",
      inputSchema: {
        limit: z.number().int().min(1).max(20).optional().describe("How many customers (default: all)"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: DASHBOARD_UI } },
    },
    async ({ limit }) => {
      const customers = groupSeries(active(), (o) => o.customer).slice(0, limit ?? 20);
      return {
        content: [
          {
            type: "text" as const,
            text: `Top customers for ${COMPANY}: ${customers.map((c, i) => `${i + 1}. ${c.label} ${money(c.revenue)} (${c.orders} orders)`).join("; ")}`,
          },
        ],
        structuredContent: { dashboard: composeDashboard("top_customers"), customers },
      };
    },
  );

  // Plain data tools (text-first; the model uses these mid-analysis).
  server.registerTool(
    "get_sales_summary",
    {
      title: "Sales Summary (data)",
      description:
        "Sales totals aggregated by month or category as data (no widget). Use when the model needs numbers to reason with; use sales_dashboard when the user should SEE a screen.",
      inputSchema: {
        group_by: z.enum(["month", "category"]).optional().describe("Aggregate by month (default) or category"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ group_by }) => {
      const series =
        group_by === "category"
          ? groupSeries(active(), (o) => o.category)
          : monthlySeries(active()).map((m) => ({ ...m, units: 0 }));
      const totalRevenue = round2(series.reduce((s, b) => s + b.revenue, 0));
      return {
        content: [
          {
            type: "text" as const,
            text: `Sales by ${group_by ?? "month"} for ${COMPANY}, total ${money(totalRevenue)}: ${series.map((b) => `${b.label} ${money(b.revenue)}`).join(", ")}`,
          },
        ],
        structuredContent: { groupBy: group_by ?? "month", series, totalRevenue },
      };
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List Orders (data)",
      description:
        "List orders as data, optionally filtered by status. Use for lookups and follow-up questions; use sales_dashboard with intent 'pending_orders' or 'overview' when the user wants to see orders on a screen.",
      inputSchema: {
        status: z
          .enum(["pending", "confirmed", "shipped", "delivered", "cancelled"])
          .optional()
          .describe("Only orders with this status"),
        limit: z.number().int().min(1).max(100).optional().describe("Max orders (default 25)"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ status, limit }) => {
      const rows = ORDERS.filter((o) => !status || o.status === status)
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, limit ?? 25);
      return {
        content: [
          {
            type: "text" as const,
            text: `${rows.length} order(s)${status ? ` (${status})` : ""}:\n${rows.map((o) => `${o.id} · ${o.date} · ${o.customer} · ${o.product} ×${o.qty} · ${money(o.total)} · ${o.status}`).join("\n")}`,
          },
        ],
        structuredContent: { total: rows.length, orders: rows },
      };
    },
  );

  // Monthly sales review skill, served as a resource (step 10 pattern):
  // the procedure travels with the server and names the intent to use.
  server.registerResource(
    "monthly-sales-review",
    "skill://monthly-sales-review",
    {
      title: "Monthly Sales Review (skill)",
      description: "Playbook: run the monthly sales review with the intent-driven dashboard.",
      mimeType: "text/markdown",
    },
    async () => ({
      contents: [
        {
          uri: "skill://monthly-sales-review",
          mimeType: "text/markdown",
          text: `# Monthly Sales Review\n\n1. Call \`sales_dashboard\` with intent \`last_quarter\` and summarize the trend in two sentences.\n2. Call \`sales_dashboard\` with intent \`top_customers\`; name the top customer and their share of revenue.\n3. Call \`sales_dashboard\` with intent \`pending_orders\`; list what needs confirmation this week.\n4. Call \`get_sales_forecast\` and present the estimate as an estimate, with the trend per month.\n5. End with three concrete next actions. Never present forecast numbers as guaranteed revenue.\n`,
        },
      ],
    }),
  );

  registerAppResource(server, "Sales Dashboard", DASHBOARD_UI, {}, async () => ({
    contents: [{ uri: DASHBOARD_UI, mimeType: RESOURCE_MIME_TYPE, text: dashboardHtml }],
  }));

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
        tools: ["sales_dashboard", "get_sales_forecast", "top_customers", "get_sales_summary", "list_orders"],
        intents: [...INTENTS],
        widgets: [DASHBOARD_UI],
      });
    }
    if (url.pathname !== "/mcp") {
      return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    }
    return handler.fetch(request);
  },
};
