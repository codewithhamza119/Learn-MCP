// Live check — real MCP client over Streamable HTTP against wrangler dev.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const BASE = "http://127.0.0.1:8787";
const failures = [];
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures.push(name);
}

const health = await fetch(`${BASE}/health`).then((r) => r.json()).catch(() => null);
check("health endpoint", health?.ok === true, JSON.stringify(health));

const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`));
const client = new Client({ name: "live-check", version: "1.0.0" }, { capabilities: {} });
await client.connect(transport);

const { tools } = await client.listTools();
check("26 tools listed", tools.length === 26, `got ${tools.length}`);
for (const n of ["get_dashboard", "lookup_by_barcode", "get_stock_history", "get_reorder_suggestions", "export_inventory_csv", "import_products_csv"]) {
  check(`tool present: ${n}`, tools.some((t) => t.name === n));
}

const dash = await client.callTool({ name: "get_dashboard", arguments: {} });
const d = dash.structuredContent;
check("dashboard KPIs", d.totalProducts === 40 && d.totalUnits === 441 && Math.abs(d.totalStockValue - 89446) < 0.01, `${d.totalProducts} products, ${d.totalUnits} units, $${d.totalStockValue}`);
check("dashboard valueByCategory", d.valueByCategory?.[0]?.category === "Laptops" && Math.abs(d.valueByCategory[0].value - 26824) < 0.01);
check("dashboard topByValue", d.topByValue?.[0]?.sku === "SKU-LAP-003");
check("dashboard recentMovements array", Array.isArray(d.recentMovements));

const bc = await client.callTool({ name: "lookup_by_barcode", arguments: { barcode: "8901234567101" } });
check("barcode lookup", bc.structuredContent.sku === "SKU-LAP-001");

const re = await client.callTool({ name: "get_reorder_suggestions", arguments: {} });
check("reorder suggestions total", Math.abs(re.structuredContent.grandTotal - 17601) < 0.01, `$${re.structuredContent.grandTotal}`);
check("reorder skips open-PO items", !JSON.stringify(re.structuredContent).includes("SKU-AUD-025"));

const csv = await client.callTool({ name: "export_inventory_csv", arguments: {} });
check("CSV export", csv.structuredContent.count === 40 && csv.structuredContent.csv.includes("SKU-LAP-001"));

const hist0 = await client.callTool({ name: "get_stock_history", arguments: {} });
check("history empty at start", hist0.structuredContent.movements.length === 0);

const adj = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-AUD-023", delta: 20, reason: "purchase" } });
check("adjust stock +20", adj.structuredContent.totalStock === 26);
const hist1 = await client.callTool({ name: "get_stock_history", arguments: { sku: "SKU-AUD-023" } });
check("history records the adjustment", hist1.structuredContent.movements[0]?.delta === 20);

const over = await client.callTool({ name: "adjust_stock", arguments: { sku: "SKU-ACC-028", delta: -999, reason: "sale" } });
check("overdraw refused with isError", over.isError === true);

const imp = await client.callTool({
  name: "import_products_csv",
  arguments: { csv: "sku,name,category,price,min_quantity,unit,initial_stock\nSKU-LIVE-001,Live USB-C Hub,Accessories,24.99,5,unit,5", dry_run: false, confirm: true },
});
check("CSV import applies", imp.structuredContent.mode === "APPLIED" && imp.structuredContent.created === 1);
const got = await client.callTool({ name: "get_product", arguments: { sku: "SKU-LIVE-001" } });
check("imported product readable", got.structuredContent.totalStock === 5);

const { resources } = await client.listResources();
check("inventory.csv resource listed", resources.some((r) => r.uri === "stockroom://inventory.csv"));
const res = await client.readResource({ uri: "stockroom://inventory.csv" });
check("inventory.csv readable", res.contents[0].text.includes("sku,barcode,name"));

await client.close();

// Staff view (demo only): header x-stockroom-role: staff. A staff key
// must be refused manager-only actions, with data unchanged.
const staffTransport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
  requestInit: { headers: { "x-stockroom-role": "staff" } },
});
const staff = new Client({ name: "live-check-staff", version: "1.0.0" }, { capabilities: {} });
await staff.connect(staffTransport);
const denied = await staff.callTool({ name: "import_products_csv", arguments: { csv: "sku,name\nSKU-Z-001,X", dry_run: false, confirm: true } });
check("staff import refused", denied.isError === true);
const staffOk = await staff.callTool({ name: "adjust_stock", arguments: { sku: "SKU-LAP-001", delta: -1, reason: "sale" } });
check("staff adjust works", staffOk.isError !== true && staffOk.structuredContent.totalStock === 5);
await staff.close();
if (failures.length) { console.error(`\n${failures.length} FAILURES: ${failures.join(", ")}`); process.exit(1); }
console.log("\nALL LIVE CHECKS PASSED");
