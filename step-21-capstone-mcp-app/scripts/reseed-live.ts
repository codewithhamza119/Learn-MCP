// Re-seed the live Neon catalog from the single source of truth (SEED_PRODUCTS
// / SEED_SUPPLIERS in src/store.ts) through the public MCP tools — no direct
// database access, no secrets in this file.
//
// Usage:
//   node_modules/.bin/esbuild scripts/reseed-live.ts --bundle --platform=node --format=esm --outfile=/tmp/reseed-live.mjs --log-level=error
//   node /tmp/reseed-live.mjs <base-url>
//   (base-url e.g. https://learn-mcp-step-21.codewithhamza119.workers.dev)
//
// The manager key is read from the local hidden-secrets file at run time and
// is never printed or logged. The script is idempotent and migrates any
// previous catalog to the tech catalog:
//   0. Cancel open purchase orders, then delete every product NOT in the seed
//      (deleting cancels open orders reserving them), then delete suppliers
//      no longer referenced by any product or PO.
//   1. Add missing seed suppliers.
//   2. Import the seed catalog in 5-row CSV batches (with single-row retries).
//   3. Move each product's stock to its seed location.
//   4. Recreate the demo story (open order overselling the Switch OLED +
//      open PO from SoundWave) only when none is open yet.
//   5. Verify the dashboard matches the seed figures.
import { readFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SEED_PRODUCTS, SEED_SUPPLIERS, SEED_LOCATIONS } from "../src/store.js";

const BASE = process.argv[2];
if (!BASE) { console.error("usage: reseed-live.mjs <base-url>"); process.exit(2); }
const key = readFileSync(`${process.env.HOME}/workspace/panaversity-hackathon/hidden-secrets/stockroom-manager-key.txt`, "utf8").trim();

const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } });
const client = new Client({ name: "reseed-live", version: "1.0.0" }, { capabilities: {} });
await client.connect(transport);

async function call(name: string, args: Record<string, unknown>) {
  const res = await client.callTool({ name, arguments: args });
  if ((res as { isError?: boolean }).isError) {
    const text = (res.content as { text?: string }[] | undefined)?.map((c) => c.text).join(" ") ?? "";
    throw new Error(`${name} failed: ${text}`);
  }
  return (res as { structuredContent: Record<string, unknown> }).structuredContent;
}

const seedSkus = new Set(SEED_PRODUCTS.map((p) => p.sku));

// 0. Clear the old catalog: cancel open POs (a delete is refused while a
//    product sits on one), delete non-seed products, drop orphan suppliers.
const pos = (await call("list_purchase_orders", {})) as unknown as { purchaseOrders: { id: string; status: string }[] };
for (const po of pos.purchaseOrders.filter((p) => p.status === "ordered" || p.status === "draft")) {
  await call("cancel_purchase_order", { po_id: po.id });
  console.log(`cancelled PO ${po.id}`);
}
const before = (await call("list_products", { limit: 100 })) as unknown as { products: { sku: string }[] };
for (const p of before.products.filter((x) => !seedSkus.has(x.sku))) {
  const r = (await call("delete_product", { sku: p.sku, confirm: true })) as unknown as { cancelledOrders: number };
  console.log(`deleted ${p.sku} (cancelled ${r.cancelledOrders} open order(s))`);
}
const supsBefore = (await call("list_suppliers", {})) as unknown as { suppliers: { id: string; name: string }[] };
const seedSupplierNames = new Set(SEED_SUPPLIERS.map((s) => s.name));
for (const s of supsBefore.suppliers.filter((x) => !seedSupplierNames.has(x.name))) {
  try {
    await call("delete_supplier", { supplier_id: s.id, confirm: true });
    console.log(`deleted supplier ${s.name}`);
  } catch (e) {
    console.log(`kept supplier ${s.name}: ${(e as Error).message}`);
  }
}

// 1a. Locations — the live DB still has the old location set (ensureOrg
//     only bootstraps locations for a FRESH org). Add any seed location
//     that is missing, so the move step has somewhere to move stock to.
const locs = (await call("list_locations", {})) as unknown as { locations: { name: string }[] };
for (const name of SEED_LOCATIONS) {
  if (locs.locations.some((l) => l.name === name)) { console.log(`location exists: ${name}`); continue; }
  await call("add_location", { name });
  console.log(`location added: ${name}`);
}

// 1. Suppliers — add any seed supplier that is not there yet.
const sups = (await call("list_suppliers", {})) as unknown as { suppliers: { id: string; name: string }[] };
const supIdByKey = new Map<string, string>();
for (const sup of SEED_SUPPLIERS) {
  const found = sups.suppliers.find((s) => s.name === sup.name);
  if (found) { supIdByKey.set(sup.key, found.id); console.log(`supplier exists: ${sup.name}`); continue; }
  const created = (await call("add_supplier", { name: sup.name, contact: sup.contact, terms: sup.terms })) as unknown as { id: string };
  supIdByKey.set(sup.key, created.id);
  console.log(`supplier added: ${sup.name}`);
}

// 2. Products — which SKUs already exist?
const existing = (await call("list_products", { limit: 100 })) as unknown as { products: { sku: string; totalStock: number }[] };
const have = new Map(existing.products.map((p) => [p.sku, p.totalStock]));
const csvRows = ["sku,barcode,name,category,price,min_quantity,unit,initial_stock,supplier_id,description"];
for (const p of SEED_PRODUCTS) {
  const qty = p.stock.reduce((n, s) => n + s.qty, 0);
  const already = have.has(p.sku);
  const initial = already ? 0 : qty;
  const cell = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  csvRows.push([p.sku, p.barcode, p.name, p.category, p.price, p.minQuantity, p.unit, initial, supIdByKey.get(p.supplier) ?? "", p.description].map(cell).join(","));
}
// Import in small batches: one 40-row call makes ~250 sequential Neon
// queries inside a single Worker request and rows start failing past the
// first few ("could not import this row"); 5-row batches mostly succeed,
// but individual rows still fail flakily (~1 in 4) — so failed rows are
// retried one at a time, which always works.
let created = 0, updated = 0, failed = 0;
const header = csvRows[0];
const rowBySku = new Map<string, string>();
for (let i = 1; i < csvRows.length; i++) rowBySku.set(csvRows[i].split(",")[0], csvRows[i]);
const failedSkus: string[] = [];
for (let i = 1; i < csvRows.length; i += 5) {
  const batch = [header, ...csvRows.slice(i, i + 5)].join("\n");
  const imp = (await call("import_products_csv", { csv: batch, dry_run: false, confirm: true })) as unknown as { mode: string; created: number; updated: number; failed: number; results: { sku: string; action: string; note: string }[] };
  created += imp.created; updated += imp.updated; failed += imp.failed;
  for (const r of imp.results.filter((x) => x.action === "error")) { console.log(`  ERROR row ${r.sku}: ${r.note}`); failedSkus.push(r.sku); }
  console.log(`import batch rows ${i}-${Math.min(i + 4, csvRows.length - 1)}: created=${imp.created} updated=${imp.updated} failed=${imp.failed}`);
}
for (const sku of failedSkus) {
  let done = false;
  for (let attempt = 1; attempt <= 3 && !done; attempt++) {
    const imp = (await call("import_products_csv", { csv: [header, rowBySku.get(sku)!].join("\n"), dry_run: false, confirm: true })) as unknown as { failed: number; created: number; updated: number };
    if (imp.failed === 0) { done = true; created += imp.created; updated += imp.updated; failed -= 1; console.log(`retry ok: ${sku} (attempt ${attempt})`); }
    else console.log(`retry ${attempt} failed: ${sku}`);
  }
  if (!done) console.log(`STILL FAILING: ${sku}`);
}
console.log(`import total: created=${created} updated=${updated} failed=${failed}`);
if (failed > 0) throw new Error("import had failures");

// 3. Stock placement: new products land in the first location alphabetically
//    (Cold Room on the live DB, which still carries the old location set).
//    Move each product's whole stock to its seed location
//    when it sits entirely somewhere else (also repairs a partial run).
for (const p of SEED_PRODUCTS) {
  const target = p.stock[0]?.location ?? "Main Warehouse";
  const qty = p.stock.reduce((n, s) => n + s.qty, 0);
  if (qty === 0) continue;
  const got = (await call("get_product", { sku: p.sku })) as unknown as { totalStock: number; locations: { locationName: string; quantity: number }[] };
  const locs = (got.locations ?? []).filter((l) => l.quantity > 0);
  if (got.totalStock === qty && locs.length === 1 && locs[0].locationName !== target) {
    await call("move_stock", { sku: p.sku, from_location: locs[0].locationName, to_location: target, qty });
    console.log(`moved ${p.sku} x${qty} ${locs[0].locationName} -> ${target}`);
  }
}

// 4. Demo story (only when none is open yet): an open order overselling the
//    Switch OLED (5 in stock, 8 reserved) and an open PO from SoundWave for
//    the low-stock Q30 + Sony headphones (supplier cost on the PO lines).
const dashBefore = (await call("get_dashboard", {})) as unknown as { openOrders: number; openPurchaseOrders: number };
if (dashBefore.openOrders === 0) {
  const o = (await call("create_order", { sku: "SKU-GAM-040", qty: 8 })) as unknown as { id: string };
  console.log(`demo order created: ${o.id} (SKU-GAM-040 x8, oversold)`);
}
if (dashBefore.openPurchaseOrders === 0) {
  const po = (await call("create_purchase_order", {
    supplier_id: supIdByKey.get("swe"),
    items: [
      { sku: "SKU-AUD-025", qty: 20, unit_price: 55 },
      { sku: "SKU-AUD-023", qty: 10, unit_price: 280 },
    ],
  })) as unknown as { id: string };
  console.log(`demo PO created: ${po.id} (SoundWave, Q30 x20 + Sony XM5 x10)`);
}

// 5. Verify the dashboard.
const dash = (await call("get_dashboard", {})) as unknown as { totalProducts: number; totalUnits: number; totalStockValue: number; lowStockCount: number; outOfStockCount: number; openOrders: number; openPurchaseOrders: number; oversoldCount: number; valueByCategory: { category: string; value: number }[]; topByValue: { sku: string }[] };
console.log(`DASHBOARD: ${dash.totalProducts} products, ${dash.totalUnits} units, $${dash.totalStockValue.toFixed(2)} | low ${dash.lowStockCount}, out ${dash.outOfStockCount}, orders ${dash.openOrders}, POs ${dash.openPurchaseOrders}, oversold ${dash.oversoldCount}`);
console.log(`TOP CATEGORY: ${dash.valueByCategory[0]?.category} $${dash.valueByCategory[0]?.value} | TOP PRODUCT: ${dash.topByValue[0]?.sku}`);
const ok = dash.totalProducts === 40 && dash.totalUnits === 441 && Math.abs(dash.totalStockValue - 89446) < 0.01 && dash.lowStockCount === 8 && dash.outOfStockCount === 2 && dash.openOrders === 1 && dash.openPurchaseOrders === 1 && dash.oversoldCount === 1;
if (!ok) { console.error("DASHBOARD DOES NOT MATCH THE EXPECTED SEED FIGURES"); process.exit(1); }
console.log("RESEED OK");
await client.close();
