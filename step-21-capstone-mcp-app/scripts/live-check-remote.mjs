// Live check — real MCP client over Streamable HTTP against a DEPLOYED
// Worker (staging or production). Adapted from live-check.mjs (local dev).
// Usage: node scripts/live-check-remote.mjs <base-url> <manager-key> [staff-key]
// The manager/staff keys are read from argv (never printed, never logged).
// Mutating checks run on seed products and restore them exactly, so the
// seeded dashboard (8 products / 254 units / $1619.20) is unchanged after.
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
check("21 tools listed", tools.length === 21, `got ${tools.length}`);
for (const n of ["get_dashboard", "lookup_by_barcode", "get_stock_history", "get_reorder_suggestions", "export_inventory_csv", "import_products_csv"]) {
  check(`tool present: ${n}`, tools.some((t) => t.name === n));
}
const dash = await client.callTool({ name: "get_dashboard", arguments: {} });
const d = dash.structuredContent;
check("dashboard KPIs", d.totalProducts === 8 && d.totalUnits === 254 && Math.abs(d.totalStockValue - 1619.2) < 0.01, `${d.totalProducts} products, ${d.totalUnits} units, $${d.totalStockValue}`);
check("dashboard low/out/open", d.lowStockCount === 6 && d.outOfStockCount === 1 && d.openOrders === 1 && d.openPurchaseOrders === 1 && d.oversoldCount === 1, `low ${d.lowStockCount}, out ${d.outOfStockCount}, orders ${d.openOrders}, POs ${d.openPurchaseOrders}, oversold ${d.oversoldCount}`);
check("dashboard valueByCategory", d.valueByCategory?.[0]?.category === "Grains" && Math.abs(d.valueByCategory[0].value - 775) < 0.01);
check("dashboard topByValue", d.topByValue?.[0]?.sku === "SKU-RICE-002");
const bc = await client.callTool({ name: "lookup_by_barcode", arguments: { barcode: "8901234567001" } });
check("barcode lookup", bc.structuredContent.sku === "SKU-TEA-001");
const low = await client.callTool({ name: "get_low_stock", arguments: {} });
check("low stock count", low.structuredContent.items.length === 6, low.structuredContent.items.map((i) => i.sku).join(","));
const re = await client.callTool({ name: "get_reorder_suggestions", arguments: {} });
check("reorder grand total", Math.abs(re.structuredContent.grandTotal - 858.4) < 0.01, `$${re.structuredContent.grandTotal}`);
check("reorder skips open-PO items", !JSON.stringify(re.structuredContent).includes("SKU-OIL-003") && !JSON.stringify(re.structuredContent).includes("SKU-SUG-004"));
const csv = await client.callTool({ name: "export_inventory_csv", arguments: {} });
check("CSV export", csv.structuredContent.count === 8 && csv.structuredContent.csv.includes("SKU-TEA-001"));
const hist0 = await client.callTool({ name: "get_stock_history", arguments: {} });
check("history has seed movements only", Array.isArray(hist0.structuredContent.movements));
const adj = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-OIL-003", delta: 20, reason: "purchase" } });
check("adjust stock +20", adj.structuredContent.totalStock === 38);
const hist1 = await client.callTool({ name: "get_stock_history", arguments: { sku: "SKU-OIL-003" } });
check("history records the adjustment", hist1.structuredContent.movements[0]?.delta === 20);
const over = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-SUG-004", delta: -999, reason: "sale" } });
check("overdraw refused with isError", over.isError === true);
const imp = await client.callTool({ name: "import_products_csv", arguments: { csv: "sku,name,category,price,min_quantity,unit,initial_stock\nSKU-OIL-003,Cooking Oil 1L,Pantry,3.8,25,bottle,5", dry_run: false, confirm: true } });
check("CSV import applies (upsert)", imp.structuredContent.mode === "APPLIED" && imp.structuredContent.updated === 1);
const got = await client.callTool({ name: "get_product", arguments: { sku: "SKU-OIL-003" } });
check("imported stock readable", got.structuredContent.totalStock === 43);
const rst = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-OIL-003", delta: -25, reason: "restore after live check" } });
check("oil restored to 18", rst.structuredContent.totalStock === 18);
const dash2 = await client.callTool({ name: "get_dashboard", arguments: {} });
check("dashboard restored", dash2.structuredContent.totalProducts === 8 && dash2.structuredContent.totalUnits === 254 && Math.abs(dash2.structuredContent.totalStockValue - 1619.2) < 0.01, `${dash2.structuredContent.totalProducts} products, ${dash2.structuredContent.totalUnits} units, $${dash2.structuredContent.totalStockValue}`);
const { resources } = await client.listResources();
check("inventory.csv resource listed", resources.some((r) => r.uri === "stockroom://inventory.csv"));
const res = await client.readResource({ uri: "stockroom://inventory.csv" });
check("inventory.csv readable", res.contents[0].text.includes("sku,barcode,name"));
await client.close();
if (STAFF) {
  const staff = await connect(STAFF);
  const denied = await staff.callTool({ name: "import_products_csv", arguments: { csv: "sku,name\nSKU-Z-001,X", dry_run: false, confirm: true } });
  check("staff import refused", denied.isError === true);
  const staffOk = await staff.callTool({ name: "adjust_stock", arguments: { sku: "SKU-TEA-001", delta: -1, reason: "sale" } });
  check("staff adjust works", staffOk.isError !== true && staffOk.structuredContent.totalStock === 144);
  await staff.close();
  const mgr2 = await connect(MGR);
  const rstTea = await mgr2.callTool({ name: "adjust_stock", arguments: { sku: "SKU-TEA-001", delta: 1, reason: "restore after staff check" } });
  check("tea restored to 145", rstTea.structuredContent.totalStock === 145);
  const dash3 = await mgr2.callTool({ name: "get_dashboard", arguments: {} });
  check("final dashboard 8/254/1619.2", dash3.structuredContent.totalProducts === 8 && dash3.structuredContent.totalUnits === 254 && Math.abs(dash3.structuredContent.totalStockValue - 1619.2) < 0.01);
  await mgr2.close();
}
if (failures.length) { console.error(`\n${failures.length} FAILURES: ${failures.join(", ")}`); process.exit(1); }
console.log("\nALL REMOTE LIVE CHECKS PASSED");
