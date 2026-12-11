// Inventory Dashboard widget — KPI cards + searchable product table.
// Used by `get_dashboard` and `list_products` (both return structuredContent
// the widget can render: KPIs when present, products table when present).
import { App } from "@modelcontextprotocol/ext-apps";
import { CSS, esc, money, stockBadge, stockBar, mountCss, toolResultStructured } from "./common.js";

mountCss();
const root = document.getElementById("app")!;

interface ProductRow {
  sku: string; name: string; category: string; price: number;
  minQuantity: number; totalStock: number; reserved: number;
  available: number; isLow: boolean; isOversold: boolean;
}

let data: Record<string, unknown> = {};
let filter = "";
let gotData = false;

function applyResult(params: unknown): void {
  const sc = toolResultStructured<Record<string, unknown>>(params);
  if (sc) {
    data = { ...data, ...sc };
    gotData = true;
    render();
  }
}

function render(): void {
  const kpis = [
    ["Products", data.totalProducts],
    ["Units in stock", data.totalUnits],
    ["Stock value", typeof data.totalStockValue === "number" ? money(data.totalStockValue) : undefined],
    ["Low stock", data.lowStockCount],
    ["Out of stock", data.outOfStockCount],
    ["Oversold", data.oversoldCount],
    ["Open orders", data.openOrders],
    ["Open POs", data.openPurchaseOrders],
  ].filter(([, v]) => v !== undefined);
  const products = (data.products as ProductRow[] | undefined) ?? [];
  const valueByCategory = (data.valueByCategory as { category: string; value: number; units: number }[] | undefined) ?? [];
  const topByValue = (data.topByValue as { sku: string; name: string; value: number }[] | undefined) ?? [];
  const recentMovements = (data.recentMovements as { sku: string; delta: number; reason: string; createdAt: string }[] | undefined) ?? [];
  const maxCat = Math.max(0, ...valueByCategory.map((c) => c.value));
  // `get_dashboard` returns KPIs + categories + movements but NO `products`
  // array (only `list_products` does), so gating the empty state on
  // `products.length` showed "No product data yet" under a fully populated
  // dashboard. The empty state means "no tool result has arrived at all":
  // show it only when nothing has arrived yet, never once any real data is
  // on screen (KPIs already say "Products 0" for a genuinely empty org).
  const hasData = gotData && (kpis.length > 0 || products.length > 0 || valueByCategory.length > 0 || topByValue.length > 0 || recentMovements.length > 0);
  const shown = products.filter((p) =>
    !filter ||
    p.name.toLowerCase().includes(filter) ||
    p.sku.toLowerCase().includes(filter) ||
    p.category.toLowerCase().includes(filter),
  );
  root.innerHTML = `
    <div class="wrap">
      <h1>📦 Stockroom Inventory</h1>
      <p class="sub">${esc(data.orgName ?? "Your company")} — live stock, updated by the tools below.</p>
      ${kpis.length ? `<div class="kpis">${kpis.map(([l, v]) => `<div class="kpi"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`).join("")}</div>` : ""}
      ${valueByCategory.length ? `
        <h2>Stock value by category</h2>
        <table>
          <tbody>
            ${valueByCategory.map((c) => `<tr>
              <td style="width:130px"><strong>${esc(c.category)}</strong><br/><span class="sub">${c.units} units</span></td>
              <td><div class="bar"><i style="width:${maxCat ? Math.round((c.value / maxCat) * 100) : 0}%"></i></div></td>
              <td style="text-align:right"><strong>${money(c.value)}</strong></td>
            </tr>`).join("")}
          </tbody>
        </table>` : ""}
      ${topByValue.length ? `
        <h2>Top products by stock value</h2>
        <table>
          <tbody>
            ${topByValue.map((p, i) => `<tr><td>${i + 1}. <strong>${esc(p.name)}</strong> <span class="sub">${esc(p.sku)}</span></td><td style="text-align:right"><strong>${money(p.value)}</strong></td></tr>`).join("")}
          </tbody>
        </table>` : ""}
      ${recentMovements.length ? `
        <h2>Recent stock movements</h2>
        <table>
          <tbody>
            ${recentMovements.map((m) => `<tr><td><strong>${esc(m.sku)}</strong> <span class="sub">${esc(m.createdAt.slice(0, 19).replace("T", " "))}</span></td><td style="text-align:right"><strong>${m.delta > 0 ? "+" : ""}${m.delta}</strong></td><td><span class="sub">${esc(m.reason)}</span></td></tr>`).join("")}
          </tbody>
        </table>` : ""}
      ${products.length ? `
        <input id="q" type="search" placeholder="Search products, SKUs, categories…" value="${esc(filter)}" />
        <table>
          <thead><tr><th>Product</th><th>Stock</th><th>Level</th><th>Status</th></tr></thead>
          <tbody>
            ${shown.map((p) => `<tr>
              <td><strong>${esc(p.name)}</strong><br/><span class="sub">${esc(p.sku)} · ${esc(p.category)} · ${money(p.price)}</span></td>
              <td>${p.totalStock} <span class="sub">(${p.available} avail.)</span><br/>${stockBar(p)}</td>
              <td><span class="sub">min ${p.minQuantity}</span></td>
              <td>${stockBadge(p)}</td>
            </tr>`).join("") || `<tr><td colspan="4" class="empty">No products match "${esc(filter)}".</td></tr>`}
          </tbody>
        </table>` : hasData ? "" : `<p class="empty">No product data yet — ask for the dashboard or product list.</p>`}
    </div>`;
  const q = document.getElementById("q") as HTMLInputElement | null;
  q?.addEventListener("input", () => {
    filter = q.value.toLowerCase();
    const rows = root.querySelectorAll("tbody tr");
    // Re-render cheaply: keep the input focused by only filtering rows.
    rows.forEach((tr) => {
      const t = (tr.textContent ?? "").toLowerCase();
      (tr as HTMLElement).style.display = !filter || t.includes(filter) ? "" : "none";
    });
  });
}

const app = new App({ name: "stockroom-dashboard", version: "1.0.0" });
app.ontoolresult = (params) => applyResult(params);
app.ontoolinput = () => render();
// Complete the MCP Apps handshake (ui/initialize). Without connect() the
// host never learns the widget is ready and ChatGPT times the card out —
// Claude tolerates a missing handshake, ChatGPT does not. Handlers are
// registered first so no one-shot notification is missed. If the host does
// not answer, the static render above still stands.
//
// Self-fetch fallback: some hosts never deliver `ui/tool-result` to the
// widget (the card opens but stays empty). If no result arrived shortly
// after the handshake, the widget calls the read-only `get_dashboard`
// tool itself through the App bridge and renders that. The tool call is
// re-checked server-side against the same company, exactly like a model
// call, so no data can leak across companies.
app.connect()
  .then(() => {
    setTimeout(async () => {
      if (gotData) return;
      try {
        const res = await app.callServerTool({ name: "get_dashboard", arguments: {} });
        applyResult(res);
      } catch (e) {
        console.warn("[stockroom] dashboard self-fetch failed:", e);
      }
    }, 1000);
  })
  .catch((e) => console.warn("[stockroom] widget connect failed:", e));
render();
