// Low Stock Alerts widget — every product below its minimum, lowest first,
// with a suggested reorder quantity (reorder to twice the minimum).
import { App } from "@modelcontextprotocol/ext-apps";
import { CSS, esc, money, mountCss, toolResultStructured } from "./common.js";

mountCss();
const root = document.getElementById("app")!;

interface LowItem {
  sku: string; name: string; category: string; price: number;
  minQuantity: number; totalStock: number; available: number; suggestedReorder: number;
}

let items: LowItem[] = [];
let orgName = "";
let gotData = false;

function applyResult(params: unknown): void {
  const sc = toolResultStructured<{ items?: LowItem[]; orgName?: string }>(params);
  if (sc) {
    items = sc.items ?? [];
    orgName = sc.orgName ?? "";
    gotData = true;
    render();
  }
}

function render(): void {
  root.innerHTML = `
    <div class="wrap">
      <h1>⚠️ Low Stock Alerts</h1>
      <p class="sub">${!gotData ? "Loading low-stock alerts…" : `${esc(orgName)} — ${items.length ? `${items.length} item(s) below minimum. Suggested reorder tops each item up to twice its minimum.` : "Nothing is low on stock. 🎉"}`}</p>
      ${items.length ? `<table>
        <thead><tr><th>Product</th><th>Stock</th><th>Min</th><th>Reorder</th></tr></thead>
        <tbody>
          ${items.map((p) => `<tr>
            <td><strong>${esc(p.name)}</strong><br/><span class="sub">${esc(p.sku)} · ${esc(p.category)} · ${money(p.price)}</span></td>
            <td><span class="badge ${p.totalStock === 0 ? "out" : "low"}">${p.totalStock} left</span><br/><span class="sub">${p.available} available</span></td>
            <td>${p.minQuantity}</td>
            <td><strong>+${p.suggestedReorder}</strong></td>
          </tr>`).join("")}
        </tbody>
      </table>
      <p class="sub">Ask the model to create a purchase order for these items — it will group them by supplier and ask you to confirm first.</p>` : ""}
    </div>`;
}

const app = new App({ name: "stockroom-low-stock", version: "1.0.0" });
app.ontoolresult = (params) => applyResult(params);
// Complete the MCP Apps handshake (ui/initialize). Without connect() the
// host never learns the widget is ready and ChatGPT times the card out —
// Claude tolerates a missing handshake, ChatGPT does not. Handlers are
// registered first so no one-shot notification is missed.
//
// Self-fetch fallback (same reason as the dashboard widget): if the host
// never delivers `ui/tool-result`, call the read-only `get_low_stock`
// tool through the App bridge once, shortly after the handshake.
app.connect()
  .then(() => {
    setTimeout(async () => {
      if (gotData) return;
      try {
        const res = await app.callServerTool({ name: "get_low_stock", arguments: {} });
        applyResult(res);
      } catch (e) {
        console.warn("[stockroom] low-stock self-fetch failed:", e);
      }
    }, 1000);
  })
  .catch((e) => console.warn("[stockroom] widget connect failed:", e));
render();
