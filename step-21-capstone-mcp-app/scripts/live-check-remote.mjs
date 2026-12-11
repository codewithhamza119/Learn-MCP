// Live check — real MCP client over Streamable HTTP against a DEPLOYED
// Worker (staging or production). Adapted from live-check.mjs (local dev).
// Usage: node scripts/live-check-remote.mjs <base-url> <manager-key> [staff-key]
// The manager/staff keys are read from argv (never printed, never logged).
// Mutating checks run on seed products and restore them exactly, so the
// seeded dashboard (40 products / 441 units / $89,446.00) is unchanged after.
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const BASE = process.argv[2];
const MGR = process.argv[3];
const STAFF = process.argv[4] || null;
if (!BASE || !MGR) { console.error("usage: live-check-remote.mjs <base-url> <manager-key> [staff-key]"); process.exit(2); }
const failures = [];
function check(name, cond, detail = "") { console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`); if (!cond) failures.push(name); }
async function connect(key) {
  const t = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } });
  const c = new Client({ name: "live-check-remote", version: "1.0.0" }, { capabilities: {} });
  await c.connect(t); return c;
}
const health = await fetch(`${BASE}/health`).then((r) => r.json()).catch(() => null);
check("health endpoint", health?.ok === true, JSON.stringify(health));
const client = await connect(MGR);
const { tools } = await client.listTools();
check("31 tools listed", tools.length === 31, `got ${tools.length}`);
for (const n of ["get_dashboard", "lookup_by_barcode", "get_stock_history", "get_reorder_suggestions", "export_inventory_csv", "import_products_csv", "get_audit_log", "get_daily_briefing", "get_inventory_report", "get_supplier_performance", "submit_purchase_order"]) {
  check(`tool present: ${n}`, tools.some((t) => t.name === n));
}
const dash = await client.callTool({ name: "get_dashboard", arguments: {} });
const d = dash.structuredContent;
check("dashboard KPIs", d.totalProducts === 40 && d.totalUnits === 441 && Math.abs(d.totalStockValue - 89446) < 0.01, `${d.totalProducts} products, ${d.totalUnits} units, $${d.totalStockValue}`);
check("dashboard low/out/open", d.lowStockCount === 8 && d.outOfStockCount === 2 && d.openOrders === 1 && d.openPurchaseOrders === 1 && d.oversoldCount === 1, `low ${d.lowStockCount}, out ${d.outOfStockCount}, orders ${d.openOrders}, POs ${d.openPurchaseOrders}, oversold ${d.oversoldCount}`);
check("dashboard valueByCategory", d.valueByCategory?.[0]?.category === "Laptops" && Math.abs(d.valueByCategory[0].value - 26824) < 0.01);
check("dashboard topByValue", d.topByValue?.[0]?.sku === "SKU-LAP-003");
const brief = await client.callTool({ name: "get_daily_briefing", arguments: {} });
const b = brief.structuredContent;
check("daily briefing", b.totalProducts === 40 && b.totalUnits === 441 && b.lowStockCount === 8 && b.oversold[0]?.sku === "SKU-GAM-040" && Math.abs(b.reorderCost - 17601) < 0.01, `reorder $${b.reorderCost}`);
const rep = await client.callTool({ name: "get_inventory_report", arguments: { period_days: 30 } });
const r = rep.structuredContent;
check("inventory report", r.totalProducts === 40 && Math.abs(r.totalStockValue - 89446) < 0.01 && Array.isArray(r.supplierSpend) && r.supplierSpend.length === 0, `value $${r.totalStockValue}, spend rows ${r.supplierSpend.length}`);
const perf = await client.callTool({ name: "get_supplier_performance", arguments: {} });
const swe = perf.structuredContent.suppliers.find((s) => s.supplierName === "SoundWave Electronics");
check("supplier performance", swe && swe.totalPOs >= 1 && swe.orderedPOs >= 1 && swe.receivedSpend === 0 && swe.productsLinked === 6, JSON.stringify(swe));
const bc = await client.callTool({ name: "lookup_by_barcode", arguments: { barcode: "8901234567101" } });
check("barcode lookup", bc.structuredContent.sku === "SKU-LAP-001");
const low = await client.callTool({ name: "get_low_stock", arguments: {} });
check("low stock count", low.structuredContent.items.length === 8, low.structuredContent.items.map((i) => i.sku).join(","));
const re = await client.callTool({ name: "get_reorder_suggestions", arguments: {} });
check("reorder grand total", Math.abs(re.structuredContent.grandTotal - 17601) < 0.01, `$${re.structuredContent.grandTotal}`);
check("reorder skips open-PO items", !JSON.stringify(re.structuredContent).includes("SKU-AUD-025"));
const csv = await client.callTool({ name: "export_inventory_csv", arguments: {} });
check("CSV export", csv.structuredContent.count === 40 && csv.structuredContent.csv.includes("SKU-LAP-001"));
const hist0 = await client.callTool({ name: "get_stock_history", arguments: {} });
check("history readable", Array.isArray(hist0.structuredContent.movements));
const adj = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-AUD-023", delta: 20, reason: "live check purchase", reason_code: "purchase", reference: "live-check" } });
check("adjust stock +20", adj.structuredContent.totalStock === 26);
const hist1 = await client.callTool({ name: "get_stock_history", arguments: { sku: "SKU-AUD-023" } });
check("history records the adjustment", hist1.structuredContent.movements[0]?.delta === 20);
check("history reason carries code + reference", hist1.structuredContent.movements[0]?.reason === "[purchase] live check purchase (ref: live-check)", hist1.structuredContent.movements[0]?.reason);
const audit = await client.callTool({ name: "get_audit_log", arguments: { action: "stock.adjusted", limit: 5 } });
check("audit log records the adjustment", audit.structuredContent.events.some((e) => e.action === "stock.adjusted" && e.entityId === "SKU-AUD-023" && e.actorRole === "manager"));
const over = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-ACC-028", delta: -999, reason: "sale" } });
check("overdraw refused with isError", over.isError === true);
const imp = await client.callTool({ name: "import_products_csv", arguments: { csv: "sku,name,category,price,min_quantity,unit,initial_stock\nSKU-AUD-023,Sony WH-1000XM5 Headphones,Audio,399,3,unit,5", dry_run: false, confirm: true } });
check("CSV import applies (upsert)", imp.structuredContent.mode === "APPLIED" && imp.structuredContent.updated === 1);
const got = await client.callTool({ name: "get_product", arguments: { sku: "SKU-AUD-023" } });
check("imported stock readable", got.structuredContent.totalStock === 31);
const rst = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-AUD-023", delta: -25, reason: "restore after live check" } });
check("headphones restored to 6", rst.structuredContent.totalStock === 6);
const dash2 = await client.callTool({ name: "get_dashboard", arguments: {} });
check("dashboard restored", dash2.structuredContent.totalProducts === 40 && dash2.structuredContent.totalUnits === 441 && Math.abs(dash2.structuredContent.totalStockValue - 89446) < 0.01, `${dash2.structuredContent.totalProducts} products, ${dash2.structuredContent.totalUnits} units, $${dash2.structuredContent.totalStockValue}`);
// Draft PO lifecycle: create draft -> receive refused -> submit -> cancel.
// Nothing is ever received, so no stock changes and no supplier spend.
const sups = await client.callTool({ name: "list_suppliers", arguments: {} });
const sweId = sups.structuredContent.suppliers.find((s) => s.name === "SoundWave Electronics").id;
const draft = await client.callTool({ name: "create_purchase_order", arguments: { supplier_id: sweId, items: [{ sku: "SKU-AUD-023", qty: 1, unit_price: 280 }], draft: true } });
check("draft PO created", draft.structuredContent.status === "draft", draft.structuredContent.id);
const recvDraft = await client.callTool({ name: "receive_purchase_order", arguments: { po_id: draft.structuredContent.id } });
check("draft PO cannot be received", recvDraft.isError === true);
const submitted = await client.callTool({ name: "submit_purchase_order", arguments: { po_id: draft.structuredContent.id } });
check("draft PO submitted", submitted.structuredContent.status === "ordered");
const cancelled = await client.callTool({ name: "cancel_purchase_order", arguments: { po_id: draft.structuredContent.id } });
check("submitted PO cancelled (no stock change)", cancelled.structuredContent.status === "cancelled");
const dash2b = await client.callTool({ name: "get_dashboard", arguments: {} });
check("dashboard unchanged after draft cycle", dash2b.structuredContent.totalUnits === 441 && Math.abs(dash2b.structuredContent.totalStockValue - 89446) < 0.01);
const { resources } = await client.listResources();
check("inventory.csv resource listed", resources.some((r) => r.uri === "stockroom://inventory.csv"));
const res = await client.readResource({ uri: "stockroom://inventory.csv" });
check("inventory.csv readable", res.contents[0].text.includes("sku,barcode,name"));
await client.close();
if (STAFF) {
  const staff = await connect(STAFF);
  const denied = await staff.callTool({ name: "import_products_csv", arguments: { csv: "sku,name\nSKU-Z-001,X", dry_run: false, confirm: true } });
  check("staff import refused", denied.isError === true);
  const staffOk = await staff.callTool({ name: "adjust_stock", arguments: { sku: "SKU-LAP-001", delta: -1, reason: "sale" } });
  check("staff adjust works", staffOk.isError !== true && staffOk.structuredContent.totalStock === 5);
  await staff.close();
  const mgr2 = await connect(MGR);
  const rstTea = await mgr2.callTool({ name: "adjust_stock", arguments: { sku: "SKU-LAP-001", delta: 1, reason: "restore after staff check" } });
  check("macbook restored to 6", rstTea.structuredContent.totalStock === 6);
  const dash3 = await mgr2.callTool({ name: "get_dashboard", arguments: {} });
  check("final dashboard 40/441/89446", dash3.structuredContent.totalProducts === 40 && dash3.structuredContent.totalUnits === 441 && Math.abs(dash3.structuredContent.totalStockValue - 89446) < 0.01);
  await mgr2.close();
}
if (failures.length) { console.error(`\n${failures.length} FAILURES: ${failures.join(", ")}`); process.exit(1); }
console.log("\nALL REMOTE LIVE CHECKS PASSED");
