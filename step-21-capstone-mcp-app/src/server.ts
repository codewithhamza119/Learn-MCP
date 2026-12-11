// Stockroom Inventory — MCP server.
// Built fresh per request (stateless): createMcpHandler factory calls
// buildServer() on every request, so nothing about a request lives in
// module scope. The org comes from the authenticated request (index.ts),
// NEVER from tool input — that is what makes tenant isolation hold.
//
// Tools follow the repo's conventions: Zod schemas on every input/output,
// annotations (readOnly/destructive/idempotent), recoverable errors.
// Every app tool returns BOTH text (for the model) and structuredContent
// (for the widget) — text-only clients still get the full answer.

import { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  MemoryStore,
  NeonStore,
  StockroomError,
  DEMO_ORG_ID,
  DEMO_ORG_NAME,
  type OrgContext,
  type Store,
} from "./store.js";

export interface Env {
  DATABASE_URL?: string;
  STOCKROOM_API_KEYS?: string; // JSON: { "<api-key>": "<orgId>" }
  STOCKROOM_DEMO?: string; // "true" allows the demo org without a key (local dev)
  STOCKROOM_RATE_LIMIT_PER_MIN?: string; // per-company req/min, default 120
}

export type WidgetMap = Record<string, string>;

const SERVER_NAME = "stockroom-inventory";
const SERVER_VERSION = "1.0.0";

/** Constant-time string equality: compares every byte and never returns
 * early on content, so a wrong key reveals nothing about which bytes
 * matched. Length is folded into the accumulator, never branched on. */
function timingSafeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  let diff = aBytes.length ^ bBytes.length;
  const len = Math.max(aBytes.length, bBytes.length);
  for (let i = 0; i < len; i++) {
    diff |= (aBytes[i % aBytes.length] ?? 0) ^ (bBytes[i % bBytes.length] ?? 0);
  }
  return diff === 0;
}

/**
 * The API key the client presented: the Authorization Bearer header first,
 * else the `?api_key=` query parameter. ChatGPT's custom MCP form has no
 * Bearer/API-key field (OAuth or no auth only), so a client that cannot send
 * the header may pass the same key as `?api_key=`. Only this exact
 * parameter name is accepted; no other name is read. The key is never
 * logged — only whether auth succeeded, in index.ts.
 */
export function extractApiKey(req: Request | undefined): string {
  const fromHeader = req?.headers?.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (fromHeader) return fromHeader;
  try {
    return new URL(req?.url ?? "").searchParams.get("api_key") ?? "";
  } catch {
    return "";
  }
}

export function resolveOrg(req: Request | undefined, env: Env): OrgContext | null {
  const apiKey = extractApiKey(req);
  // STOCKROOM_API_KEYS: JSON map key -> orgId (manager), or key -> {org, role}.
  // A key's role is fixed at issue time; staff keys can read and do daily
  // ops, manager keys can also add products/suppliers, create/receive POs
  // and import CSV. Roles are enforced server-side (needManager), never
  // trusted from the client.
  let keys: Record<string, string | { org: string; role?: string }> = {};
  try {
    keys = env.STOCKROOM_API_KEYS ? (JSON.parse(env.STOCKROOM_API_KEYS) as Record<string, string | { org: string; role?: string }>) : {};
  } catch {
    keys = {};
  }
  // Constant-time lookup over every configured key: the total time does not
  // depend on which bytes of the presented key matched.
  let entry: string | { org: string; role?: string } | undefined;
  if (apiKey) {
    for (const candidate of Object.keys(keys)) {
      if (timingSafeEqual(apiKey, candidate)) entry = keys[candidate];
    }
  }
  if (entry !== undefined) {
    const orgId = typeof entry === "string" ? entry : entry.org;
    const role = typeof entry === "string" ? "manager" : entry.role === "staff" ? "staff" : "manager";
    return { orgId, orgName: orgId, role };
  }
  // Demo mode only when NO keys are configured at all. As soon as
  // STOCKROOM_API_KEYS is set (production), an API key is required.
  // Demo role is manager (the demo user IS the company owner); send
  // header `x-stockroom-role: staff` to try the staff view. In production
  // the role always comes from the key, never from a header.
  if (env.STOCKROOM_DEMO === "true" && !env.STOCKROOM_API_KEYS) {
    // Local dev / demo: no key configured yet — serve the demo org.
    const roleHeader = req?.headers?.get("x-stockroom-role") ?? "";
    return { orgId: DEMO_ORG_ID, orgName: DEMO_ORG_NAME, role: roleHeader === "staff" ? "staff" : "manager" };
  }
  return null;
}

export function createStore(env: Env): Store {
  if (env.DATABASE_URL) return new NeonStore(env.DATABASE_URL);
  return new MemoryStore();
}

function errText(e: unknown): { content: { type: "text"; text: string }[]; isError: true } {
  const msg = e instanceof StockroomError ? e.message : "Something went wrong. Please try again.";
  return { content: [{ type: "text" as const, text: `Stockroom: ${msg}` }], isError: true as const };
}

function productLine(p: { sku: string; name: string; category: string; totalStock: number; reserved: number; available: number; price: number; minQuantity: number; isLow: boolean; isOversold: boolean }): string {
  const flags = [p.isOversold ? "OVERSOLD" : "", p.isLow ? "LOW STOCK" : ""].filter(Boolean).join(" · ");
  return `${p.sku} — ${p.name} (${p.category}): ${p.totalStock} in stock, ${p.reserved} reserved, ${p.available} available · $${p.price.toFixed(2)} · min ${p.minQuantity}${flags ? ` · ${flags}` : ""}`;
}

/** Minimal CSV parser: handles quoted fields with commas and doubled quotes. */
export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const split = (line: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') { cur += '"'; i++; } else { quoted = false; }
        } else { cur += ch; }
      } else if (ch === '"') { quoted = true; }
      else if (ch === ",") { out.push(cur); cur = ""; }
      else { cur += ch; }
    }
    out.push(cur);
    return out.map((v) => v.trim());
  };
  const header = split(lines[0]).map((h) => h.toLowerCase());
  return lines.slice(1).map((line) => {
    const vals = split(line);
    const row: Record<string, string> = {};
    header.forEach((h, i) => { row[h] = vals[i] ?? ""; });
    return row;
  });
}

function csvCell(v: string | number | null | undefined): string {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function inventoryCsv(products: { sku: string; barcode?: string; name: string; category: string; price: number; minQuantity: number; unit: string; totalStock: number; reserved: number; available: number; supplierId?: string | null }[]): string {
  const header = "sku,barcode,name,category,price,min_quantity,unit,total_stock,reserved,available,supplier_id";
  const rows = products.map((p) => [
    p.sku, p.barcode ?? "", p.name, p.category, p.price, p.minQuantity, p.unit,
    p.totalStock, p.reserved, p.available, p.supplierId ?? "",
  ].map(csvCell).join(","));
  return [header, ...rows].join("\n");
}

export function buildServer(org: OrgContext, store: Store, widgets: WidgetMap): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {}, resources: {}, prompts: {} } },
  );

  const needManager = () => {
    if (org.role !== "manager") {
      throw new StockroomError("Only a manager can do this. Ask a manager in your company to approve it.", "forbidden");
    }
  };

  // Audit trail (11 Dec 2026): every mutation records WHO (the key's role)
  // did WHAT, WHEN — the audit log real inventory systems keep. It is
  // AWAITED inside the handler: a fire-and-forget audit write after the
  // response is unreliable on Workers (the isolate can be suspended
  // before the Neon round-trip lands — verified live 11 Dec: 0 events
  // recorded until the write was awaited). A failed audit write still
  // never fails the mutation it describes — it is caught and logged.
  const audit = async (action: string, entityType: string, entityId: string, summary: string): Promise<void> => {
    try {
      await store.recordAudit(org.orgId, { action, actorRole: org.role, entityType, entityId, summary });
    } catch (e) {
      console.log(JSON.stringify({ ts: new Date().toISOString(), event: "audit_failed", org: org.orgId, action, error: e instanceof Error ? e.message : "unknown" }));
    }
  };

  // -- Step 1: hello ---------------------------------------------------------
  server.registerTool(
    "stockroom_greet",
    {
      title: "Greet",
      description: "Say hello from Stockroom Inventory and show which company you are signed in as.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => ({
      content: [{ type: "text" as const, text: `Hello from Stockroom Inventory! You are signed in as ${org.orgName} (${org.orgId}), role: ${org.role}. Ask me about stock, low stock, suppliers or purchase orders.` }],
      structuredContent: { orgId: org.orgId, orgName: org.orgName, role: org.role },
    }),
  );

  // -- Dashboard (MCP App) ---------------------------------------------------
  registerAppTool(
    server,
    "get_dashboard",
    {
      title: "Inventory Dashboard",
      description: "Show the inventory KPI dashboard: total products, units, stock value, low-stock and out-of-stock counts, open orders and purchase orders, plus stock value by category, top products by value and recent stock movements.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: "ui://stockroom/dashboard.html" } },
    },
    async () => {
      try {
        const d = await store.getDashboard(org.orgId);
        const topCat = d.valueByCategory[0];
        const text = `Inventory dashboard for ${org.orgName}: ${d.totalProducts} products, ${d.totalUnits} units in stock worth $${d.totalStockValue.toFixed(2)}. ${d.lowStockCount} low-stock, ${d.outOfStockCount} out of stock, ${d.oversoldCount} oversold. ${d.openOrders} open orders, ${d.openPurchaseOrders} open purchase orders.` +
          (topCat ? ` Biggest category by value: ${topCat.category} ($${topCat.value.toFixed(2)}, ${topCat.units} units).` : "") +
          (d.recentMovements.length ? ` Recent movements: ${d.recentMovements.slice(0, 3).map((m) => `${m.sku} ${m.delta > 0 ? "+" : ""}${m.delta} (${m.reason})`).join("; ")}.` : "");
        return { content: [{ type: "text" as const, text }], structuredContent: { orgName: org.orgName, ...d } };
      } catch (e) {
        return errText(e);
      }
    },
  );

  // -- Products --------------------------------------------------------------
  registerAppTool(
    server,
    "list_products",
    {
      title: "List Products",
      description: "List products with live stock levels. Filter by search text, category, price range or stock status; sort by name, price, stock or stock value.",
      inputSchema: {
        search: z.string().trim().max(100).optional().describe("Text to match against name, SKU, barcode or category"),
        category: z.string().trim().max(60).optional().describe("Category to filter by"),
        low_stock_only: z.boolean().optional().describe("Only products below their minimum quantity"),
        in_stock_only: z.boolean().optional().describe("Only products with stock above zero"),
        min_price: z.number().min(0).max(1_000_000).optional().describe("Minimum unit price in USD"),
        max_price: z.number().min(0).max(1_000_000).optional().describe("Maximum unit price in USD"),
        sort_by: z.enum(["name", "price", "stock", "value"]).optional().describe("Sort order (default: name)"),
        limit: z.number().int().min(1).max(100).optional().describe("Max products to return (default 50)"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: "ui://stockroom/dashboard.html" } },
    },
    async (args) => {
      try {
        const { products, total } = await store.listProducts(org.orgId, {
          search: args.search, category: args.category, lowStockOnly: args.low_stock_only,
          inStockOnly: args.in_stock_only, minPrice: args.min_price, maxPrice: args.max_price,
          sortBy: args.sort_by, limit: args.limit,
        });
        const text = products.length === 0
          ? `No products found for ${org.orgName}.`
          : `Found ${total} product(s) for ${org.orgName}:\n` + products.map(productLine).join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: {
            orgName: org.orgName, total,
            products: products.map((p) => ({ sku: p.sku, barcode: p.barcode ?? null, name: p.name, category: p.category, price: p.price, minQuantity: p.minQuantity, totalStock: p.totalStock, reserved: p.reserved, available: p.available, isLow: p.isLow, isOversold: p.isOversold, supplierId: p.supplierId ?? null })),
          },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "get_product",
    {
      title: "Get Product",
      description: "Get one product by SKU or barcode, with stock by location, reserved and available quantities.",
      inputSchema: { sku: z.string().trim().min(1).max(64).describe("Product SKU (e.g. SKU-LAP-001) or barcode (e.g. 8901234567101)") },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const p = (await store.getProduct(org.orgId, args.sku)) ?? (await store.getProductByBarcode(org.orgId, args.sku));
        if (!p) throw new StockroomError(`No product with SKU or barcode ${args.sku} in ${org.orgName}.`, "not_found");
        const locs = p.locations.map((l) => `  - ${l.locationName}: ${l.quantity}`).join("\n");
        return {
          content: [{ type: "text" as const, text: `${productLine(p)}${p.barcode ? `\nBarcode: ${p.barcode}` : ""}\nStock by location:\n${locs || "  (no stock recorded)"}` }],
          structuredContent: { sku: p.sku, barcode: p.barcode ?? null, name: p.name, category: p.category, price: p.price, minQuantity: p.minQuantity, totalStock: p.totalStock, reserved: p.reserved, available: p.available, isLow: p.isLow, isOversold: p.isOversold, supplierId: p.supplierId ?? null, locations: p.locations },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "lookup_by_barcode",
    {
      title: "Lookup by Barcode",
      description: "Find a product by scanning its barcode (EAN-13/UPC). Returns the product with live stock.",
      inputSchema: { barcode: z.string().trim().min(1).max(32).describe("Barcode to scan, e.g. 8901234567001") },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const p = await store.getProductByBarcode(org.orgId, args.barcode);
        if (!p) throw new StockroomError(`No product with barcode ${args.barcode} in ${org.orgName}.`, "not_found");
        return {
          content: [{ type: "text" as const, text: productLine(p) }],
          structuredContent: { sku: p.sku, barcode: p.barcode ?? null, name: p.name, category: p.category, price: p.price, minQuantity: p.minQuantity, totalStock: p.totalStock, reserved: p.reserved, available: p.available, isLow: p.isLow, isOversold: p.isOversold },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "add_product",
    {
      title: "Add Product",
      description: "Add a new product to the catalog with an optional initial stock quantity, barcode and preferred supplier. Managers only.",
      inputSchema: {
        sku: z.string().trim().min(1).max(64).describe("Unique SKU, e.g. SKU-LAP-002"),
        name: z.string().trim().min(1).max(120).describe("Product name"),
        category: z.string().trim().min(1).max(60).describe("Category, e.g. Laptops"),
        description: z.string().trim().max(500).optional().describe("Short description"),
        price: z.number().min(0).max(1_000_000).describe("Unit price in USD"),
        min_quantity: z.number().int().min(0).max(1_000_000).describe("Reorder point — below this the product counts as low stock"),
        unit: z.string().trim().max(20).optional().describe("Unit, e.g. unit"),
        initial_stock: z.number().int().min(0).max(1_000_000).optional().describe("Initial stock quantity (default 0)"),
        barcode: z.string().trim().max(32).optional().describe("Barcode (EAN-13/UPC) for scanning, e.g. 8901234567113"),
        supplier_id: z.string().trim().max(64).optional().describe("Preferred supplier id from list_suppliers (for reorder suggestions)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        needManager();
        const p = await store.addProduct(org.orgId, {
          sku: args.sku, name: args.name, category: args.category,
          description: args.description ?? "", price: args.price,
          minQuantity: args.min_quantity, unit: args.unit ?? "unit",
          initialStock: args.initial_stock ?? 0,
          barcode: args.barcode, supplierId: args.supplier_id ?? null,
        });
        await audit("product.added", "product", p.sku, `Added ${p.sku} — ${p.name} (${p.category}) at $${p.price.toFixed(2)}, ${p.totalStock} in stock`);
        return {
          content: [{ type: "text" as const, text: `Added ${p.sku} — ${p.name} (${p.category}) at $${p.price.toFixed(2)}, min ${p.minQuantity}, ${p.totalStock} in stock.${p.barcode ? ` Barcode: ${p.barcode}.` : ""}` }],
          structuredContent: { sku: p.sku, barcode: p.barcode ?? null, name: p.name, category: p.category, price: p.price, minQuantity: p.minQuantity, totalStock: p.totalStock, supplierId: p.supplierId ?? null },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "delete_product",
    {
      title: "Delete Product",
      description: "Permanently delete a product and its stock rows. Any open order reserving it is cancelled first and its reservation released. Refused while the product is on a draft or ordered purchase order — cancel that purchase order first. Two-step confirmation: call first without confirm to preview, then again with confirm=true to apply. Managers only.",
      inputSchema: {
        sku: z.string().trim().min(1).max(64).describe("Product SKU"),
        confirm: z.boolean().optional().describe("Confirm the permanent delete (default false)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        needManager();
        if (!args.confirm) {
          const p = await store.getProduct(org.orgId, args.sku);
          if (!p) throw new StockroomError(`No product with SKU ${args.sku}.`, "not_found");
          throw new StockroomError(`Delete not confirmed — call delete_product again with confirm=true to permanently delete ${p.sku} (${p.name}, ${p.totalStock} in stock, ${p.reserved} reserved). This cannot be undone.`, "validation");
        }
        const r = await store.deleteProduct(org.orgId, args.sku);
        await audit("product.deleted", "product", r.sku, `Deleted ${r.sku}${r.cancelledOrders > 0 ? `; cancelled ${r.cancelledOrders} open order(s)` : ""}`);
        return {
          content: [{ type: "text" as const, text: `Deleted ${r.sku} and its stock rows.` + (r.cancelledOrders > 0 ? ` Cancelled ${r.cancelledOrders} open order(s) reserving it; their reservations are released.` : "") }],
          structuredContent: { sku: r.sku, cancelledOrders: r.cancelledOrders },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  registerAppTool(
    server,
    "adjust_stock",
    {
      title: "Adjust Stock",
      description: "Add or remove stock for a product (purchase, sale, damage, recount). Negative stock is refused. Give a reason code so the audit trail can be filtered by cause, and a document reference (PO, order or invoice number) when one exists.",
      inputSchema: {
        sku: z.string().trim().min(1).max(64).describe("Product SKU"),
        delta: z.number().int().min(-1_000_000).max(1_000_000).describe("Change in units: positive to add, negative to remove (cannot go below zero)"),
        reason: z.string().trim().min(1).max(120).describe("Why the stock is changing, e.g. 'sold 2 at the counter'"),
        reason_code: z.enum(["sale", "purchase", "damaged", "returned", "recount", "shrinkage", "transfer", "adjustment", "other"]).optional().describe("Machine-readable cause: sale, purchase, damaged, returned, recount, shrinkage, transfer, adjustment, other"),
        reference: z.string().trim().max(64).optional().describe("Document reference, e.g. a purchase-order id, customer order id or invoice number"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: "ui://stockroom/adjust-stock.html" } },
    },
    async (args) => {
      try {
        // Stored reason carries the code + reference so stock history and
        // the audit trail stay filterable: "[sale] sold 2 (ref: ord_123)".
        // Plain free-text reasons from older clients still work unchanged.
        const storedReason = args.reason_code
          ? `[${args.reason_code}] ${args.reason}${args.reference ? ` (ref: ${args.reference})` : ""}`
          : args.reason;
        const p = await store.adjustStock(org.orgId, args.sku, args.delta, storedReason);
        await audit("stock.adjusted", "stock", p.sku, `Adjusted ${p.sku} by ${args.delta > 0 ? "+" : ""}${args.delta} (${storedReason}); now ${p.totalStock} in stock`);
        const verb = args.delta > 0 ? "Added" : "Removed";
        return {
          content: [{ type: "text" as const, text: `${verb} ${Math.abs(args.delta)} unit(s) of ${p.sku} — ${p.name} (${storedReason}). New stock: ${p.totalStock} (${p.available} available).` }],
          structuredContent: { sku: p.sku, name: p.name, delta: args.delta, reason: storedReason, reasonCode: args.reason_code ?? null, reference: args.reference ?? null, totalStock: p.totalStock, available: p.available, isLow: p.isLow },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "list_locations",
    {
      title: "List Locations",
      description: "List the storage locations (warehouse, shelves, secure cabinet) stock can sit in.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const locs = await store.listLocations(org.orgId);
        return {
          content: [{ type: "text" as const, text: locs.length === 0 ? "No locations yet." : `Locations for ${org.orgName}:\n` + locs.map((l) => `- ${l.name}`).join("\n") }],
          structuredContent: { locations: locs.map((l) => ({ id: l.id, name: l.name })) },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "add_location",
    {
      title: "Add Location",
      description: "Add a storage location (name is unique per company). Managers only.",
      inputSchema: {
        name: z.string().trim().min(1).max(80).describe("Location name, e.g. 'Secure Cabinet'"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        needManager();
        const loc = await store.addLocation(org.orgId, args.name);
        await audit("location.added", "location", loc.name, `Added location ${loc.name}`);
        return {
          content: [{ type: "text" as const, text: `Added location ${loc.name}.` }],
          structuredContent: { id: loc.id, name: loc.name },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "move_stock",
    {
      title: "Move Stock",
      description: "Move a quantity of a product from one location to another.",
      inputSchema: {
        sku: z.string().trim().min(1).max(64).describe("Product SKU"),
        from_location: z.string().trim().min(1).max(80).describe("Location name to move from, e.g. 'Main Warehouse'"),
        to_location: z.string().trim().min(1).max(80).describe("Location name to move to"),
        qty: z.number().int().min(1).max(100_000).describe("Quantity to move"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        const locs = await store.listLocations(org.orgId);
        const from = locs.find((l) => l.name.toLowerCase() === args.from_location.toLowerCase());
        const to = locs.find((l) => l.name.toLowerCase() === args.to_location.toLowerCase());
        if (!from) throw new StockroomError(`Unknown location "${args.from_location}".`, "not_found");
        if (!to) throw new StockroomError(`Unknown location "${args.to_location}".`, "not_found");
        const p = await store.moveStock(org.orgId, args.sku, from.id, to.id, args.qty);
        await audit("stock.moved", "stock", p.sku, `Moved ${args.qty} of ${p.sku} from ${from.name} to ${to.name}`);
        return {
          content: [{ type: "text" as const, text: `Moved ${args.qty} unit(s) of ${p.sku} — ${p.name} from ${from.name} to ${to.name}. Total stock unchanged: ${p.totalStock}.` }],
          structuredContent: { sku: p.sku, name: p.name, from: from.name, to: to.name, qty: args.qty, totalStock: p.totalStock },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  registerAppTool(
    server,
    "get_low_stock",
    {
      title: "Low Stock Alerts",
      description: "List every product below its minimum quantity, lowest first, with a suggested reorder quantity.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: "ui://stockroom/low-stock.html" } },
    },
    async () => {
      try {
        const items = await store.getLowStock(org.orgId);
        const sups = await store.listSuppliers(org.orgId);
        const supName = (id: string | null | undefined) => sups.find((s) => s.id === id)?.name ?? "Unassigned";
        const text = items.length === 0
          ? `Good news — nothing is low on stock at ${org.orgName}.`
          : `Low stock at ${org.orgName} (${items.length} item(s)):\n` + items.map((p) => `${productLine(p)} · reorder ~${Math.max(p.minQuantity * 2 - p.totalStock, 1)} from ${supName(p.supplierId)}`).join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: {
            orgName: org.orgName,
            items: items.map((p) => ({ sku: p.sku, name: p.name, category: p.category, price: p.price, minQuantity: p.minQuantity, totalStock: p.totalStock, available: p.available, suggestedReorder: Math.max(p.minQuantity * 2 - p.totalStock, 1), supplierId: p.supplierId ?? null, supplierName: supName(p.supplierId) })),
          },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "search_products",
    {
      title: "Search Products",
      description: "Search products by meaning-ish text match across SKU, name, category and description, best match first. (pgvector semantic search is the documented next step; see NOTES.md.)",
      inputSchema: { query: z.string().trim().min(1).max(100).describe("What to look for, e.g. 'macbook' or 'cable'") },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const items = await store.searchProducts(org.orgId, args.query);
        const text = items.length === 0
          ? `Nothing matched "${args.query}".`
          : `Matches for "${args.query}":\n` + items.map(productLine).join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { query: args.query, items: items.map((p) => ({ sku: p.sku, name: p.name, category: p.category, totalStock: p.totalStock, available: p.available })) },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  // -- Stock history, reorder suggestions, CSV (extras) ----------------------
  server.registerTool(
    "get_stock_history",
    {
      title: "Stock History",
      description: "Show the stock audit log: every stock change (add, remove, receive, move, import) with quantity, reason and time, newest first. Filter by SKU to see one product's history.",
      inputSchema: {
        sku: z.string().trim().max(64).optional().describe("Product SKU to filter by (omit for all products)"),
        limit: z.number().int().min(1).max(100).optional().describe("Max entries (default 20)"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const moves = await store.listMovements(org.orgId, args.sku, args.limit ?? 20);
        const text = moves.length === 0
          ? `No stock movements recorded${args.sku ? ` for ${args.sku}` : ""}.`
          : `Stock history${args.sku ? ` for ${args.sku}` : ""} (newest first):\n` + moves.map((m) => `${m.createdAt.slice(0, 19).replace("T", " ")} · ${m.sku} ${m.delta > 0 ? "+" : ""}${m.delta} · ${m.reason}`).join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { sku: args.sku ?? null, movements: moves.map((m) => ({ id: m.id, sku: m.sku, delta: m.delta, reason: m.reason, createdAt: m.createdAt })) },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "get_audit_log",
    {
      title: "Audit Log",
      description: "Show the audit trail: who (manager or staff) did what, when — every product, stock, supplier, purchase-order and customer-order change, newest first. Filter by action, e.g. 'stock.adjusted', to answer 'who changed this?'",
      inputSchema: {
        action: z.string().trim().max(64).optional().describe("Filter by dotted action, e.g. 'stock.adjusted', 'po.received', 'product.added'"),
        limit: z.number().int().min(1).max(100).optional().describe("Max entries (default 20)"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const events = await store.listAuditEvents(org.orgId, { action: args.action, limit: args.limit ?? 20 });
        const text = events.length === 0
          ? `No audit events recorded${args.action ? ` for action ${args.action}` : ""}.`
          : `Audit log for ${org.orgName} (newest first):\n` + events.map((e) => `${e.createdAt.slice(0, 19).replace("T", " ")} · ${e.actorRole} · ${e.action} · ${e.summary}`).join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { events: events.map((e) => ({ id: e.id, action: e.action, actorRole: e.actorRole, entityType: e.entityType, entityId: e.entityId, summary: e.summary, createdAt: e.createdAt })) },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "get_daily_briefing",
    {
      title: "Daily Briefing",
      description: "The morning briefing for a shop owner: dashboard KPIs, low-stock items with their reorder cost, oversold products, open purchase orders and open customer orders, plus recent stock movements — everything that needs attention today, in one call.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const d = await store.getDashboard(org.orgId);
        const low = await store.getLowStock(org.orgId);
        const pos = await store.listPurchaseOrders(org.orgId);
        const moves = await store.listMovements(org.orgId, undefined, 5);
        const { products } = await store.listProducts(org.orgId, { limit: 1000 });
        const sups = await store.listSuppliers(org.orgId);
        const supName = (id: string | null | undefined) => sups.find((s) => s.id === id)?.name ?? "Unassigned";
        const openPos = pos.filter((po) => po.status === "ordered" || po.status === "draft");
        const onOrder = new Set(pos.filter((po) => po.status === "ordered").flatMap((po) => po.items.map((i) => i.sku)));
        const toReorder = low.filter((p) => !onOrder.has(p.sku));
        const reorderCost = Math.round(toReorder.reduce((n, p) => n + Math.max(p.minQuantity * 2 - p.totalStock, 1) * p.price, 0) * 100) / 100;
        const oversold = products.filter((p) => p.isOversold);
        const text =
          `Daily briefing for ${org.orgName}: ${d.totalProducts} products, ${d.totalUnits} units worth $${d.totalStockValue.toFixed(2)}.\n` +
          `Low stock: ${low.length} item(s)${toReorder.length ? ` — ${toReorder.length} still need ordering, about $${reorderCost.toFixed(2)} to top up` : " — all already on order"}. ${d.outOfStockCount} out of stock.\n` +
          `Oversold: ${oversold.length ? oversold.map((p) => `${p.sku} (available ${p.available})`).join(", ") : "none"}.\n` +
          `Open purchase orders: ${openPos.length}${openPos.length ? ` — ${openPos.map((po) => `${po.id} (${po.supplierName}, ${po.status})`).join("; ")}` : ""}. Open customer orders: ${d.openOrders}.\n` +
          (moves.length ? `Recent: ${moves.map((m) => `${m.sku} ${m.delta > 0 ? "+" : ""}${m.delta} (${m.reason})`).join("; ")}.` : "No recent stock movements.");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: {
            orgName: org.orgName,
            totalProducts: d.totalProducts, totalUnits: d.totalUnits, totalStockValue: d.totalStockValue,
            lowStockCount: d.lowStockCount, outOfStockCount: d.outOfStockCount, oversoldCount: d.oversoldCount,
            openOrders: d.openOrders, openPurchaseOrders: d.openPurchaseOrders,
            lowStock: low.map((p) => ({ sku: p.sku, name: p.name, totalStock: p.totalStock, minQuantity: p.minQuantity, suggestedReorder: Math.max(p.minQuantity * 2 - p.totalStock, 1), supplierName: supName(p.supplierId), alreadyOnOrder: onOrder.has(p.sku) })),
            reorderCost,
            oversold: oversold.map((p) => ({ sku: p.sku, name: p.name, totalStock: p.totalStock, reserved: p.reserved, available: p.available })),
            openPurchaseOrdersList: openPos.map((po) => ({ id: po.id, supplierName: po.supplierName, status: po.status, total: po.items.reduce((n, i) => n + i.qty * i.unitPrice, 0) })),
            recentMovements: moves.map((m) => ({ sku: m.sku, delta: m.delta, reason: m.reason, createdAt: m.createdAt })),
          },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "get_inventory_report",
    {
      title: "Inventory Report",
      description: "A period inventory report: current valuation and value by category, stock movements in the last N days (units in, units out, net), top movers, and lifetime supplier spend from received purchase orders. Use it for the weekly or monthly stock review.",
      inputSchema: {
        period_days: z.number().int().min(1).max(365).optional().describe("Days to look back for movements (default 30)"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const periodDays = args.period_days ?? 30;
        const r = await store.getInventoryReport(org.orgId, periodDays);
        const top = r.valueByCategory[0];
        const mover = r.topMovers[0];
        const spend = r.supplierSpend[0];
        const text =
          `Inventory report for ${org.orgName} (last ${periodDays} days): ${r.totalProducts} products, ${r.totalUnits} units worth $${r.totalStockValue.toFixed(2)}${top ? ` — biggest category ${top.category} ($${top.value.toFixed(2)})` : ""}.\n` +
          `Movements: +${r.movementSummary.inboundUnits} in, -${r.movementSummary.outboundUnits} out, net ${r.movementSummary.netUnits > 0 ? "+" : ""}${r.movementSummary.netUnits} across ${r.movementSummary.count} entries.` +
          (mover ? ` Top mover: ${mover.sku} (${mover.unitsMoved} units).` : "") +
          (spend ? ` Top supplier spend (lifetime, received POs): ${spend.supplierName} $${spend.totalSpend.toFixed(2)} across ${spend.poCount} order(s).` : " No supplier spend yet — nothing received.");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { orgName: org.orgName, ...r },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "get_reorder_suggestions",
    {
      title: "Reorder Suggestions",
      description: "Suggest what to reorder: every low-stock product grouped by its preferred supplier, with suggested quantity (to twice the minimum) and estimated cost. Products already on an open purchase order are excluded.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const low = await store.getLowStock(org.orgId);
        const sups = await store.listSuppliers(org.orgId);
        const pos = await store.listPurchaseOrders(org.orgId);
        const onOrder = new Set(pos.filter((po) => po.status === "ordered").flatMap((po) => po.items.map((i) => i.sku)));
        const groups = new Map<string, { supplierId: string | null; supplierName: string; items: { sku: string; name: string; totalStock: number; minQuantity: number; suggestedQty: number; unitPrice: number; estimatedCost: number }[]; totalCost: number }>();
        for (const p of low) {
          if (onOrder.has(p.sku)) continue;
          const qty = Math.max(p.minQuantity * 2 - p.totalStock, 1);
          const name = p.supplierId ? (sups.find((s) => s.id === p.supplierId)?.name ?? "Unassigned") : "Unassigned";
          const key = p.supplierId ?? "unassigned";
          const g = groups.get(key) ?? { supplierId: p.supplierId ?? null, supplierName: name, items: [], totalCost: 0 };
          const cost = Math.round(qty * p.price * 100) / 100;
          g.items.push({ sku: p.sku, name: p.name, totalStock: p.totalStock, minQuantity: p.minQuantity, suggestedQty: qty, unitPrice: p.price, estimatedCost: cost });
          g.totalCost = Math.round((g.totalCost + cost) * 100) / 100;
          groups.set(key, g);
        }
        const list = [...groups.values()];
        const grandTotal = Math.round(list.reduce((n, g) => n + g.totalCost, 0) * 100) / 100;
        const text = list.length === 0
          ? "Nothing to reorder right now — no low-stock product is waiting for an order."
          : `Reorder suggestions (estimated total $${grandTotal.toFixed(2)}):\n` + list.map((g) => `${g.supplierName} — $${g.totalCost.toFixed(2)}:\n` + g.items.map((i) => `  - ${i.sku} ${i.name}: order ${i.suggestedQty} × $${i.unitPrice.toFixed(2)} = $${i.estimatedCost.toFixed(2)} (stock ${i.totalStock}, min ${i.minQuantity})`).join("\n")).join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { suppliers: list, grandTotal },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "export_inventory_csv",
    {
      title: "Export Inventory CSV",
      description: "Export the full product catalog with live stock as CSV text (sku, barcode, name, category, price, min_quantity, unit, total_stock, reserved, available, supplier_id). Also available as the stockroom://inventory.csv resource.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const { products } = await store.listProducts(org.orgId, { limit: 1000 });
        const csv = inventoryCsv(products);
        return {
          content: [{ type: "text" as const, text: `Inventory export for ${org.orgName}: ${products.length} product(s).\n\`\`\`csv\n${csv}\n\`\`\`` }],
          structuredContent: { count: products.length, csv },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "import_products_csv",
    {
      title: "Import Products CSV",
      description: "Bulk import products from CSV text (columns: sku,name,category,price,min_quantity,unit,initial_stock,barcode,supplier_id,description — description is optional). Two-step confirmation (step 16 pattern): call first with dry_run=true (default) to preview what would change, then call again with dry_run=false and confirm=true to apply. Managers only. Rows with errors are reported and skipped; valid rows still import.",
      inputSchema: {
        csv: z.string().max(200_000).describe("CSV text, first row is the header"),
        dry_run: z.boolean().optional().describe("Preview only, write nothing (default true)"),
        confirm: z.boolean().optional().describe("Confirm and apply the import (default false)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        needManager();
        const rows = parseCsv(args.csv);
        if (rows.length === 0) throw new StockroomError("The CSV has no data rows.", "validation");
        const dryRun = args.dry_run ?? true;
        const confirmed = args.confirm ?? false;
        const results: { row: number; sku: string; action: string; note: string }[] = [];
        let created = 0, updated = 0, failed = 0;
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          const sku = (r.sku ?? "").trim().toUpperCase();
          if (!sku || !r.name) { failed++; results.push({ row: i + 2, sku: sku || "(missing)", action: "error", note: "sku and name are required" }); continue; }
          const price = Number(r.price ?? "");
          const minQ = Number(r.min_quantity ?? "0");
          if (!Number.isFinite(price) || price < 0 || !Number.isInteger(minQ) || minQ < 0) {
            failed++; results.push({ row: i + 2, sku, action: "error", note: "price must be >= 0 and min_quantity a whole number >= 0" }); continue;
          }
          const initial = r.initial_stock === undefined || r.initial_stock === "" ? 0 : Number(r.initial_stock);
          if (!Number.isInteger(initial) || initial < 0) {
            failed++; results.push({ row: i + 2, sku, action: "error", note: "initial_stock must be a whole number >= 0" }); continue;
          }
          if (!dryRun && confirmed) {
            try {
              const res = await store.upsertProduct(org.orgId, {
                sku, name: r.name.trim(), category: (r.category ?? "General").trim(),
                description: (r.description ?? "").trim().slice(0, 500), price, minQuantity: minQ, unit: (r.unit ?? "unit").trim(),
                initialStock: initial, barcode: (r.barcode ?? "").trim() || undefined,
                supplierId: (r.supplier_id ?? "").trim() || null,
              });
              if (res.created) { created++; results.push({ row: i + 2, sku, action: "created", note: initial > 0 ? `+${initial} stock` : "" }); }
              else { updated++; results.push({ row: i + 2, sku, action: "updated", note: initial > 0 ? `+${initial} stock` : "" }); }
            } catch (e) {
              failed++;
              results.push({ row: i + 2, sku, action: "error", note: e instanceof StockroomError ? e.message : "could not import this row" });
            }
          } else {
            const exists = await store.getProduct(org.orgId, sku);
            results.push({ row: i + 2, sku, action: exists ? "would update" : "would create", note: initial > 0 ? `+${initial} stock` : "" });
            if (exists) updated++; else created++;
          }
        }
        const mode = dryRun || !confirmed ? "PREVIEW — nothing was written" : "APPLIED";
        if (mode === "APPLIED") await audit("catalog.imported", "catalog", "csv", `CSV import applied: ${created} created, ${updated} updated, ${failed} failed`);
        const text = `CSV import ${mode}: ${rows.length} row(s) — ${created} ${dryRun || !confirmed ? "would create" : "created"}, ${updated} ${dryRun || !confirmed ? "would update" : "updated"}, ${failed} failed.\n` +
          results.map((r) => `Row ${r.row} · ${r.sku} · ${r.action}${r.note ? ` · ${r.note}` : ""}`).join("\n") +
          (dryRun || !confirmed ? "\nTo apply, call again with dry_run=false and confirm=true." : "");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { mode, total: rows.length, created, updated, failed, results },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  // -- Suppliers -------------------------------------------------------------
  server.registerTool(
    "list_suppliers",
    {
      title: "List Suppliers",
      description: "List suppliers with their contact details and payment terms.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const sups = await store.listSuppliers(org.orgId);
        const text = sups.length === 0
          ? "No suppliers yet."
          : sups.map((s) => `${s.name} (${s.id}): ${s.contact}\n  Terms: ${s.terms}`).join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { suppliers: sups.map((s) => ({ id: s.id, name: s.name, contact: s.contact, terms: s.terms })) },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "add_supplier",
    {
      title: "Add Supplier",
      description: "Add a supplier. Managers only.",
      inputSchema: {
        name: z.string().trim().min(1).max(120).describe("Supplier name"),
        contact: z.string().trim().min(1).max(200).describe("Contact — email and/or phone"),
        terms: z.string().trim().min(1).max(500).describe("Payment and delivery terms"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        needManager();
        const s = await store.addSupplier(org.orgId, { name: args.name, contact: args.contact, terms: args.terms });
        await audit("supplier.added", "supplier", s.id, `Added supplier ${s.name}`);
        return {
          content: [{ type: "text" as const, text: `Added supplier ${s.name} (${s.id}). Terms: ${s.terms}` }],
          structuredContent: { id: s.id, name: s.name, contact: s.contact, terms: s.terms },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "delete_supplier",
    {
      title: "Delete Supplier",
      description: "Permanently delete a supplier. Refused while any product lists it as preferred supplier or any purchase order references it — reassign those first. Two-step confirmation: call first without confirm to preview, then again with confirm=true to apply. Managers only.",
      inputSchema: {
        supplier_id: z.string().trim().min(1).max(64).describe("Supplier id from list_suppliers"),
        confirm: z.boolean().optional().describe("Confirm the permanent delete (default false)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        needManager();
        if (!args.confirm) {
          const sups = await store.listSuppliers(org.orgId);
          const sup = sups.find((x) => x.id === args.supplier_id);
          if (!sup) throw new StockroomError(`No supplier with id ${args.supplier_id}.`, "not_found");
          throw new StockroomError(`Delete not confirmed — call delete_supplier again with confirm=true to permanently delete ${sup.name}. This cannot be undone.`, "validation");
        }
        const r = await store.deleteSupplier(org.orgId, args.supplier_id);
        await audit("supplier.deleted", "supplier", r.id, `Deleted supplier ${r.name}`);
        return {
          content: [{ type: "text" as const, text: `Deleted supplier ${r.name}.` }],
          structuredContent: { id: r.id, name: r.name },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "get_supplier_performance",
    {
      title: "Supplier Performance",
      description: "Per-supplier performance: purchase orders by status, money actually spent (received orders only — ordered-but-not-received is not spend), units supplied, products linked as preferred supplier, and the last order date. Use it to decide who to reorder from — and who to chase.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const perf = await store.getSupplierPerformance(org.orgId);
        const text = perf.length === 0
          ? "No suppliers yet."
          : `Supplier performance for ${org.orgName}:\n` + perf.map((s) => `${s.supplierName}: ${s.totalPOs} PO(s) — ${s.receivedPOs} received, ${s.orderedPOs} ordered, ${s.draftPOs} draft, ${s.cancelledPOs} cancelled · spent $${s.receivedSpend.toFixed(2)} · ${s.itemsSupplied} unit(s) supplied · ${s.productsLinked} product(s) linked${s.lastPoAt ? ` · last PO ${s.lastPoAt.slice(0, 10)}` : ""}`).join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { suppliers: perf },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  // -- Purchase orders ---------------------------------------------------------
  registerAppTool(
    server,
    "create_purchase_order",
    {
      title: "Create Purchase Order",
      description: "Create a purchase order with a supplier for one or more products. Stock is added only when the order is received. Create it as a draft (draft=true) when it still needs approval — a draft cannot be received until a manager submits it.",
      inputSchema: {
        supplier_id: z.string().trim().min(1).max(64).describe("Supplier id from list_suppliers"),
        items: z.array(z.object({
          sku: z.string().trim().min(1).max(64).describe("Product SKU"),
          qty: z.number().int().min(1).max(100_000).describe("Quantity to order"),
          unit_price: z.number().min(0).max(1_000_000).describe("Agreed unit price in USD"),
        })).min(1).max(100).describe("Items to order"),
        draft: z.boolean().optional().describe("Create as a draft for approval instead of placing the order (default false)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: "ui://stockroom/po-card.html" } },
    },
    async (args) => {
      try {
        needManager();
        const po = await store.createPurchaseOrder(org.orgId, args.supplier_id, args.items.map((i) => ({ sku: i.sku, qty: i.qty, unitPrice: i.unit_price })), { draft: args.draft ?? false });
        await audit("po.created", "purchase_order", po.id, `Created purchase order ${po.id} with ${po.supplierName} (${po.status}, ${po.items.length} item(s))`);
        const total = po.items.reduce((n, i) => n + i.qty * i.unitPrice, 0);
        return {
          content: [{ type: "text" as const, text: `Created purchase order ${po.id} with ${po.supplierName} — ${po.items.length} item(s), total $${total.toFixed(2)}. Status: ${po.status}.${po.status === "draft" ? " Submit it with submit_purchase_order when approved — it cannot be received while it is a draft." : " Stock will be added when it is received."}` }],
          structuredContent: { id: po.id, supplierName: po.supplierName, status: po.status, total, items: po.items },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "submit_purchase_order",
    {
      title: "Submit Purchase Order",
      description: "Submit a draft purchase order for fulfilment (draft -> ordered). Only drafts can be submitted. A draft cannot be received until it is submitted — receiving is the step that adds stock, so approval comes first. Managers only.",
      inputSchema: { po_id: z.string().trim().min(1).max(64).describe("Purchase order id") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        needManager();
        const po = await store.submitPurchaseOrder(org.orgId, args.po_id);
        await audit("po.submitted", "purchase_order", po.id, `Submitted draft purchase order ${po.id} (${po.supplierName}) — now ordered`);
        return {
          content: [{ type: "text" as const, text: `Submitted purchase order ${po.id} from ${po.supplierName}. Status: ordered — it can now be received.` }],
          structuredContent: { id: po.id, supplierName: po.supplierName, status: po.status, items: po.items },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "list_purchase_orders",
    {
      title: "List Purchase Orders",
      description: "List purchase orders with status and totals, newest first.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const pos = await store.listPurchaseOrders(org.orgId);
        const text = pos.length === 0
          ? "No purchase orders yet."
          : pos.map((po) => {
            const total = po.items.reduce((n, i) => n + i.qty * i.unitPrice, 0);
            return `${po.id} — ${po.supplierName} · ${po.status} · $${total.toFixed(2)} · ${po.items.map((i) => `${i.sku} ×${i.qty}`).join(", ")}`;
          }).join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { purchaseOrders: pos.map((po) => ({ id: po.id, supplierName: po.supplierName, status: po.status, total: po.items.reduce((n, i) => n + i.qty * i.unitPrice, 0), items: po.items })) },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "receive_purchase_order",
    {
      title: "Receive Purchase Order",
      description: "Mark a purchase order as received: its items are added to stock. Managers only. Receiving twice is refused — stock is never double-added.",
      inputSchema: { po_id: z.string().trim().min(1).max(64).describe("Purchase order id") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        needManager();
        const po = await store.receivePurchaseOrder(org.orgId, args.po_id);
        await audit("po.received", "purchase_order", po.id, `Received purchase order ${po.id} from ${po.supplierName}; ${po.items.map((i) => `${i.sku} ×${i.qty}`).join(", ")} added to stock`);
        return {
          content: [{ type: "text" as const, text: `Received purchase order ${po.id} from ${po.supplierName}. ${po.items.map((i) => `${i.sku} ×${i.qty}`).join(", ")} added to stock.` }],
          structuredContent: { id: po.id, supplierName: po.supplierName, status: po.status, items: po.items },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "cancel_purchase_order",
    {
      title: "Cancel Purchase Order",
      description: "Cancel a draft or ordered purchase order. Received purchase orders cannot be cancelled — their stock is already in. Managers only.",
      inputSchema: { po_id: z.string().trim().min(1).max(64).describe("Purchase order id") },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        needManager();
        const po = await store.cancelPurchaseOrder(org.orgId, args.po_id);
        await audit("po.cancelled", "purchase_order", po.id, `Cancelled purchase order ${po.id} from ${po.supplierName}; no stock changed`);
        return {
          content: [{ type: "text" as const, text: `Cancelled purchase order ${po.id} from ${po.supplierName}. Nothing was received; no stock changed.` }],
          structuredContent: { id: po.id, supplierName: po.supplierName, status: po.status, items: po.items },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  // -- Orders (reservations / oversell diagnosis) ------------------------------
  server.registerTool(
    "create_order",
    {
      title: "Create Customer Order",
      description: "Create a customer order that reserves stock. If reservations exceed stock, the product shows as oversold — a human decides, the server never silently releases a paid order's reservation.",
      inputSchema: {
        sku: z.string().trim().min(1).max(64).describe("Product SKU"),
        qty: z.number().int().min(1).max(100_000).describe("Quantity ordered"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        const o = await store.createOrder(org.orgId, args.sku, args.qty);
        await audit("order.created", "order", o.id, `Created order ${o.id} for ${args.sku} ×${args.qty} (stock reserved)`);
        const p = await store.getProduct(org.orgId, args.sku);
        const warn = p && p.isOversold ? ` Warning: ${p.sku} is now OVERSOLD (available ${p.available}). Do not auto-release — check whether the order is genuine or stale.` : "";
        return {
          content: [{ type: "text" as const, text: `Created order ${o.id} for ${args.sku} ×${args.qty} (status: open, stock reserved).${warn}` }],
          structuredContent: { id: o.id, sku: o.sku, qty: o.qty, status: o.status, available: p?.available ?? null, isOversold: p?.isOversold ?? false },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  server.registerTool(
    "cancel_order",
    {
      title: "Cancel Customer Order",
      description: "Cancel an open order and release its stock reservation. Fulfilled orders cannot be cancelled.",
      inputSchema: { order_id: z.string().trim().min(1).max(64).describe("Order id") },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const o = await store.cancelOrder(org.orgId, args.order_id);
        await audit("order.cancelled", "order", o.id, `Cancelled order ${o.id} (${o.sku} ×${o.qty}); reservation released`);
        return {
          content: [{ type: "text" as const, text: `Cancelled order ${o.id} (${o.sku} ×${o.qty}). Its stock reservation is released.` }],
          structuredContent: { id: o.id, sku: o.sku, qty: o.qty, status: o.status },
        };
      } catch (e) {
        return errText(e);
      }
    },
  );

  // -- Resources (step 3) ------------------------------------------------------
  server.registerResource(
    "catalog",
    "stockroom://catalog",
    { title: "Product Catalog", description: "The full product catalog for this company as JSON.", mimeType: "application/json" },
    async () => {
      const { products } = await store.listProducts(org.orgId, { limit: 500 });
      return { contents: [{ uri: "stockroom://catalog", mimeType: "application/json", text: JSON.stringify(products, null, 2) }] };
    },
  );

  server.registerResource(
    "supplier-terms",
    "stockroom://supplier-terms",
    { title: "Supplier Terms", description: "Payment and delivery terms for every supplier.", mimeType: "text/plain" },
    async () => {
      const sups = await store.listSuppliers(org.orgId);
      const text = sups.map((s) => `${s.name}\nContact: ${s.contact}\nTerms: ${s.terms}`).join("\n\n") || "No suppliers yet.";
      return { contents: [{ uri: "stockroom://supplier-terms", mimeType: "text/plain", text }] };
    },
  );

  server.registerResource(
    "inventory-csv",
    "stockroom://inventory.csv",
    { title: "Inventory CSV Export", description: "The full product catalog with live stock as CSV.", mimeType: "text/csv" },
    async () => {
      const { products } = await store.listProducts(org.orgId, { limit: 1000 });
      return { contents: [{ uri: "stockroom://inventory.csv", mimeType: "text/csv", text: inventoryCsv(products) }] };
    },
  );

  server.registerResource(
    "low-stock",
    "stockroom://low-stock",
    { title: "Low Stock Report", description: "Products below their minimum quantity as JSON.", mimeType: "application/json" },
    async () => {
      const items = await store.getLowStock(org.orgId);
      return { contents: [{ uri: "stockroom://low-stock", mimeType: "application/json", text: JSON.stringify(items, null, 2) }] };
    },
  );

  // -- Skills over MCP (step 10): playbook as a resource -----------------------
  server.registerResource(
    "weekly-reorder-review",
    "skill://weekly-reorder-review",
    { title: "Weekly Reorder Review (skill)", description: "Playbook: check low stock, propose purchase orders, explain each one.", mimeType: "text/markdown" },
    async () => ({
      contents: [{
        uri: "skill://weekly-reorder-review",
        mimeType: "text/markdown",
        text: `# Weekly Reorder Review\n\n1. Call \`get_low_stock\` and list every product below its minimum.\n2. For each item, suggest reordering to twice the minimum quantity.\n3. Group suggestions by supplier (see \`list_suppliers\`).\n4. Propose one purchase order per supplier with \`create_purchase_order\` — but ask the user to confirm before creating it.\n5. Never order a product that is already on an open purchase order.\n6. Explain each proposal in one line: why this product, why this quantity.\n`,
      }],
    }),
  );

  // -- Prompts (step 3) ---------------------------------------------------------
  server.registerPrompt(
    "weekly-stock-check",
    { title: "Weekly Stock Check", description: "Run the weekly stock check: dashboard, low stock, and open purchase orders.", argsSchema: {} },
    async () => ({
      messages: [{
        role: "user" as const,
        content: { type: "text" as const, text: "Run the weekly stock check for my company: show the inventory dashboard, list low-stock items with reorder suggestions, and list open purchase orders. Summarize what needs ordering this week." },
      }],
    }),
  );

  server.registerPrompt(
    "weekly-reorder-review",
    { title: "Weekly Reorder Review", description: "Review low stock and propose purchase orders, one per supplier.", argsSchema: {} },
    async () => ({
      messages: [{
        role: "user" as const,
        content: { type: "text" as const, text: "Do the weekly reorder review: check low stock, group what to reorder by supplier, and propose one purchase order per supplier. Ask me to confirm before creating any order." },
      }],
    }),
  );

  // -- MCP App UI resources (step 9) -------------------------------------------
  const uiResources: [string, string, string][] = [
    ["Inventory Dashboard", "ui://stockroom/dashboard.html", "dashboard"],
    ["Adjust Stock", "ui://stockroom/adjust-stock.html", "adjust-stock"],
    ["Low Stock Alerts", "ui://stockroom/low-stock.html", "low-stock"],
    ["Purchase Order", "ui://stockroom/po-card.html", "po-card"],
  ];
  for (const [name, uri, key] of uiResources) {
    const html = widgets[key];
    if (!html) continue;
    registerAppResource(server, name, uri, {}, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
    }));
  }

  return server;
}
