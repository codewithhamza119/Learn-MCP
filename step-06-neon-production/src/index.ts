// Step 06 — production data tools on Neon (Hyperdrive + forced RLS design;
// demo mode serves the same logic in-memory and says so — see NOTES.md).
import { handleMcp, health, unauthorized, protectedResourceMetadata, ToolError, type ToolDef } from "./mcp.ts";
import { resolveIdentity, type AuthEnv, type Identity } from "./identity.ts";
import { listOrders, getOrder, salesSummary, createOrder, SQL, type SummaryGroup } from "./orders.ts";
import { findUnscopedQuery } from "./neon.ts";

export interface Env extends AuthEnv { HYPERDRIVE?: { connectionString: string } }

const optStr = (v: unknown, max = 64): string | undefined => v === undefined ? undefined : String(v).slice(0, max);

export function buildTools(identity: Identity, env: Env): ToolDef[] {
  const source = env.HYPERDRIVE ? "neon via hyperdrive" : env.DATABASE_URL ? "neon (direct)" : "in-memory demo (no DATABASE_URL/Hyperdrive bound)";
  return [
    { name: "whoami", title: "Who am I", description: "Signed-in user, company, role and data source.", readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: () => ({ ...identity, dataSource: source }) },
    { name: "list_orders", title: "List orders", description: "Your company's orders, oldest first, keyset-cursor paginated. Filter by customer, date range or minimum total; pass nextCursor back unchanged for the next page.", readOnly: true,
      inputSchema: { type: "object", properties: {
        customer_id: { type: "string", maxLength: 64 }, from: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
        to: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, min_total: { type: "number", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 50 }, cursor: { type: "string", maxLength: 200 } },
        additionalProperties: false },
      handler: (a) => ({ ...listOrders(identity, { customerId: optStr(a.customer_id), from: optStr(a.from, 10), to: optStr(a.to, 10), minTotal: a.min_total === undefined ? undefined : Number(a.min_total), limit: a.limit === undefined ? undefined : Number(a.limit), cursor: optStr(a.cursor, 200) }), dataSource: source }) },
    { name: "get_order", title: "Get order", description: "One order of your company by id, with lines and total.", readOnly: true,
      inputSchema: { type: "object", properties: { order_id: { type: "string", maxLength: 64 } }, required: ["order_id"], additionalProperties: false },
      handler: (a) => getOrder(identity, String(a.order_id ?? "")) },
    { name: "get_sales_summary", title: "Sales summary", description: "Revenue and order count for your company grouped by month, product or customer.", readOnly: true,
      inputSchema: { type: "object", properties: { group_by: { type: "string", enum: ["month", "product", "customer"] } }, required: ["group_by"], additionalProperties: false },
      handler: (a) => {
        if (!["month", "product", "customer"].includes(String(a.group_by))) throw new ToolError("group_by must be month, product or customer.");
        return { ...salesSummary(identity, a.group_by as SummaryGroup), dataSource: source };
      } },
    { name: "create_order", title: "Create order", description: "Create an order for a customer of your company. Validated and transactional: if any line is invalid, nothing is created. Prices are the current catalogue prices, frozen on the lines.", readOnly: false,
      inputSchema: { type: "object", properties: {
        customer_id: { type: "string", maxLength: 64 },
        order_date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
        items: { type: "array", minItems: 1, maxItems: 20, items: { type: "object", properties: { product_id: { type: "string", maxLength: 64 }, quantity: { type: "integer", minimum: 1, maximum: 100000 } }, required: ["product_id", "quantity"], additionalProperties: false } } },
        required: ["customer_id", "items"], additionalProperties: false },
      handler: (a) => createOrder(identity, {
        customerId: String(a.customer_id ?? ""),
        orderDate: optStr(a.order_date, 10),
        items: (Array.isArray(a.items) ? a.items : []).map((i) => { const line = i as Record<string, unknown>; return { productId: String(line.product_id ?? ""), quantity: Number(line.quantity) }; }),
      }) },
  ];
}

const unscoped = findUnscopedQuery([SQL.listOrders, SQL.summaryByMonth, SQL.createOrder]);
if (unscoped) throw new Error(`Unscoped query refused: ${unscoped}`);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return health("learn-mcp-step-06-neon-production", { dataSource: env.HYPERDRIVE ? "hyperdrive" : env.DATABASE_URL ? "neon" : "in-memory demo" });
    if (url.pathname === "/.well-known/oauth-protected-resource") return protectedResourceMetadata(url.origin, url.origin);
    if (url.pathname !== "/mcp") return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    const identity = resolveIdentity(request, env);
    if (!identity) return unauthorized(url.origin);
    return handleMcp(request, { name: "stockroom-sales-production", version: "1.0.0" }, buildTools(identity, env));
  },
};
