// Order Form widget — linked to show_order_form. Submitting calls
// create_order back through the host (app.callServerTool), so the call runs
// as the signed-in user and every check is re-done on the server. The widget
// holds no token and never calls /mcp directly.
import { App } from "@modelcontextprotocol/ext-apps";
import { esc, money, mountCss, toolResultStructured, toolResultText } from "./common.js";

mountCss();
const root = document.getElementById("app")!;

interface Product { sku: string; name: string; category: string; price: number }
interface Data { company?: string; products?: Product[]; preselectedSku?: string | null }

let data: Data = {};
let gotData = false;
let busy = false;
let message = "";
let isError = false;

function applyResult(params: unknown): void {
  const sc = toolResultStructured<Data>(params);
  if (sc?.products) {
    data = sc;
    gotData = true;
    render();
  }
}

function render(): void {
  const products = data.products ?? [];
  root.innerHTML = `
    <div class="wrap">
      <h1>🛒 New Order</h1>
      <p class="sub">${esc(data.company ?? "Stockroom")} · the order is created by the create_order tool on the server</p>
      ${products.length ? `
      <form id="order-form">
        <label for="customer">Customer</label>
        <input id="customer" name="customer" required maxlength="120" placeholder="e.g. City Electronics Lahore" />
        <label for="sku">Product</label>
        <select id="sku" name="sku" required>
          ${products.map((p) => `<option value="${esc(p.sku)}"${data.preselectedSku === p.sku ? " selected" : ""}>${esc(p.name)} — ${money(p.price)} (${esc(p.sku)})</option>`).join("")}
        </select>
        <label for="qty">Quantity</label>
        <input id="qty" name="qty" type="number" min="1" max="100000" step="1" value="1" required />
        <p><button type="submit" ${busy ? "disabled" : ""}>${busy ? "Creating…" : "Create order"}</button></p>
      </form>` : `<p class="empty">${gotData ? "No products available." : "Loading products…"}</p>`}
      ${message ? `<div class="result${isError ? " error" : ""}" role="status">${esc(message)}</div>` : ""}
    </div>`;
  document.getElementById("order-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    const customer = String(fd.get("customer") ?? "").trim();
    const sku = String(fd.get("sku") ?? "");
    const qty = Number(fd.get("qty") ?? 0);
    if (!customer || !sku || !Number.isInteger(qty) || qty < 1) {
      message = "Please fill in customer, product and a quantity of at least 1.";
      isError = true;
      render();
      return;
    }
    busy = true;
    message = "";
    render();
    try {
      const res = await app.callServerTool({ name: "create_order", arguments: { customer, sku, qty } });
      message = toolResultText(res) ?? "Order created.";
      isError = !!(res as { isError?: boolean }).isError;
    } catch (err) {
      message = `Could not create the order: ${err instanceof Error ? err.message : String(err)}`;
      isError = true;
    } finally {
      busy = false;
      render();
    }
  });
}

const app = new App({ name: "stockroom-order-form", version: "1.0.0" });
app.ontoolresult = (params) => applyResult(params);
app.ontoolinput = () => render();
app.connect()
  .then(() => {
    setTimeout(async () => {
      if (gotData) return;
      try {
        applyResult(await app.callServerTool({ name: "show_order_form", arguments: {} }));
      } catch (e) {
        console.warn("[stockroom] order form self-fetch failed:", e);
      }
    }, 1000);
  })
  .catch((e) => console.warn("[stockroom] widget connect failed:", e));
render();
