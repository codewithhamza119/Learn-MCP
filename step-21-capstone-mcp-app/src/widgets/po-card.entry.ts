// Purchase Order card widget — shows the created PO with supplier, items,
// totals and status. The Receive button calls `receive_purchase_order`
// (managers only) and re-renders with the new status.
import { App } from "@modelcontextprotocol/ext-apps";
import { CSS, esc, money, mountCss, toolResultStructured } from "./common.js";

mountCss();
const root = document.getElementById("app")!;

interface PoItem { sku: string; qty: number; unitPrice: number }
let po: { id?: string; supplierName?: string; status?: string; total?: number; items?: PoItem[] } = {};
let message = "";

function render(): void {
  const total = po.total ?? (po.items ?? []).reduce((n, i) => n + i.qty * i.unitPrice, 0);
  root.innerHTML = `
    <div class="wrap">
      <h1>🧾 Purchase Order</h1>
      ${po.id ? `
        <p class="sub">Order <strong>${esc(po.id)}</strong> · ${esc(po.supplierName ?? "")} · Status: <strong>${esc(po.status ?? "")}</strong></p>
        <table>
          <thead><tr><th>Item</th><th>Qty</th><th>Unit price</th><th>Line total</th></tr></thead>
          <tbody>
            ${(po.items ?? []).map((i) => `<tr><td>${esc(i.sku)}</td><td>×${i.qty}</td><td>${money(i.unitPrice)}</td><td>${money(i.qty * i.unitPrice)}</td></tr>`).join("")}
          </tbody>
        </table>
        <p><strong>Total: ${money(total)}</strong></p>
        ${po.status === "ordered" ? `<p><button id="recv">Mark as received (adds stock)</button></p>` : ""}
        ${message ? `<div class="result">${esc(message)}</div>` : ""}
        <p class="sub">Stock is added only when the order is received — receiving twice is refused.</p>` : `<p class="empty">No purchase order data yet.</p>`}
    </div>`;
  const btn = document.getElementById("recv");
  btn?.addEventListener("click", async () => {
    btn.setAttribute("disabled", "");
    try {
      const res = await app.callServerTool({ name: "receive_purchase_order", arguments: { po_id: po.id } });
      const text = (res as { content?: { text?: string }[] }).content?.[0]?.text ?? "";
      message = text;
      if (!(res as { isError?: boolean }).isError) po.status = "received";
    } catch (e) {
      message = `Could not receive: ${e instanceof Error ? e.message : String(e)}`;
    }
    render();
  });
}

const app = new App({ name: "stockroom-po-card", version: "1.0.0" });
app.ontoolresult = (params) => {
  // Per the MCP Apps spec the notification params ARE the CallToolResult
  // (see common.ts toolResultStructured) — the old code read
  // `params.result`, which never exists, so the PO card stayed empty.
  const sc = toolResultStructured<typeof po>(params);
  if (sc) {
    po = { ...po, ...sc };
    render();
  }
};
// Complete the MCP Apps handshake (ui/initialize). Without connect() the
// host never learns the widget is ready and ChatGPT times the card out —
// Claude tolerates a missing handshake, ChatGPT does not. Handlers are
// registered first so no one-shot notification is missed. connect() also
// enables callServerTool() (the Receive button) without a console warning.
app.connect().catch((e) => console.warn("[stockroom] widget connect failed:", e));
render();
