// Low Stock Alerts widget — every product below its minimum, lowest first,
// with a suggested reorder quantity (reorder to twice the minimum).
import { App } from "@modelcontextprotocol/ext-apps";
import { CSS, esc, money, mountCss } from "./common.js";

mountCss();
const root = document.getElementById("app")!;

interface LowItem {
  sku: string; name: string; category: string; price: number;
  minQuantity: number; totalStock: number; available: number; suggestedReorder: number;
}

let items: LowItem[] = [];
let orgName = "";

function render(): void {
  root.innerHTML = `
    <div class="wrap">
      <h1>⚠️ Low Stock Alerts</h1>
      <p class="sub">${esc(orgName)} — ${items.length ? `${items.length} item(s) below minimum. Suggested reorder tops each item up to twice its minimum.` : "Nothing is low on stock. 🎉"}</p>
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
app.ontoolresult = (params) => {
  const result = (params as unknown as { result?: { structuredContent?: { items?: LowItem[]; orgName?: string } } }).result;
  const sc = result?.structuredContent;
  if (sc) {
    items = sc.items ?? [];
    orgName = sc.orgName ?? "";
    render();
  }
};
// Complete the MCP Apps handshake (ui/initialize). Without connect() the
// host never learns the widget is ready and ChatGPT times the card out —
// Claude tolerates a missing handshake, ChatGPT does not. Handlers are
// registered first so no one-shot notification is missed.
app.connect().catch((e) => console.warn("[stockroom] widget connect failed:", e));
render();
