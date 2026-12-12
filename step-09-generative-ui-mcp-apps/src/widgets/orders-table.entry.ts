// Orders Table widget — linked to list_orders. Renders the tool result's
// structuredContent as a table; a status filter re-calls list_orders through
// the host (app.callServerTool), so the server re-checks every call.
import { App } from "@modelcontextprotocol/ext-apps";
import { esc, money, mountCss, statusBadge, toolResultStructured } from "./common.js";

mountCss();
const root = document.getElementById("app")!;

interface OrderRow {
  id: string; date: string; customer: string; product: string;
  qty: number; total: number; status: string;
}
interface Data { company?: string; status?: string; total?: number; totalValue?: number; orders?: OrderRow[] }

let data: Data = {};
let gotData = false;
let busy = false;

function applyResult(params: unknown): void {
  const sc = toolResultStructured<Data>(params);
  if (sc) {
    data = sc;
    gotData = true;
    render();
  }
}

function render(): void {
  const orders = data.orders ?? [];
  const statuses = ["all", "pending", "confirmed", "shipped", "delivered", "cancelled"];
  root.innerHTML = `
    <div class="wrap">
      <h1>🧾 Orders</h1>
      <p class="sub">${esc(data.company ?? "Stockroom")}${gotData ? ` · ${orders.length} order(s) · total ${money(data.totalValue)}` : ""}</p>
      <label for="status">Status filter</label>
      <select id="status" ${busy ? "disabled" : ""}>
        ${statuses.map((s) => `<option value="${s}"${(data.status ?? "all") === s ? " selected" : ""}>${s}</option>`).join("")}
      </select>
      ${orders.length ? `
      <table>
        <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Product</th><th>Qty</th><th>Total</th><th>Status</th></tr></thead>
        <tbody>
          ${orders.map((o) => `<tr><td>${esc(o.id)}</td><td>${esc(o.date)}</td><td>${esc(o.customer)}</td><td>${esc(o.product)}</td><td>${esc(o.qty)}</td><td>${money(o.total)}</td><td>${statusBadge(o.status)}</td></tr>`).join("")}
        </tbody>
      </table>` : `<p class="empty">${gotData ? "No orders match this filter." : "Loading orders…"}</p>`}
    </div>`;
  document.getElementById("status")?.addEventListener("change", async (e) => {
    const status = (e.target as HTMLSelectElement).value;
    busy = true;
    render();
    try {
      const res = await app.callServerTool({
        name: "list_orders",
        arguments: status === "all" ? {} : { status },
      });
      applyResult(res);
    } catch (err) {
      console.warn("[stockroom] list_orders refetch failed:", err);
    } finally {
      busy = false;
      render();
    }
  });
}

const app = new App({ name: "stockroom-orders-table", version: "1.0.0" });
app.ontoolresult = (params) => applyResult(params);
app.ontoolinput = () => render();
// Complete the MCP Apps handshake (ui/initialize) — without connect() the
// host never learns the widget is ready. Self-fetch fallback: if no tool
// result arrives shortly after the handshake, call the read-only tool
// through the bridge and render that.
app.connect()
  .then(() => {
    setTimeout(async () => {
      if (gotData) return;
      try {
        applyResult(await app.callServerTool({ name: "list_orders", arguments: {} }));
      } catch (e) {
        console.warn("[stockroom] orders self-fetch failed:", e);
      }
    }, 1000);
  })
  .catch((e) => console.warn("[stockroom] widget connect failed:", e));
render();
