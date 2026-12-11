// Adjust Stock widget — form that calls back into the server.
// Prefills the SKU from the tool input; on submit it calls `adjust_stock`
// and renders the result (new stock level) inline.
import { App } from "@modelcontextprotocol/ext-apps";
import { CSS, esc, mountCss, toolResultStructured, toolResultText } from "./common.js";

mountCss();
const root = document.getElementById("app")!;

let sku = "";
let message = "";
let isError = false;
let busy = false;

function render(): void {
  root.innerHTML = `
    <div class="wrap">
      <h1>🔧 Adjust Stock</h1>
      <p class="sub">Add or remove units. Stock can never go below zero — the server refuses that.</p>
      <form id="f">
        <label for="sku">SKU</label>
        <input id="sku" name="sku" value="${esc(sku)}" placeholder="SKU-LAP-001" required />
        <label for="delta">Change in units (+ add, − remove)</label>
        <input id="delta" name="delta" type="number" step="1" placeholder="+10 or -5" required />
        <label for="reason">Reason</label>
        <select id="reason" name="reason">
          <option value="purchase">Purchase received</option>
          <option value="sale">Sale</option>
          <option value="damaged">Damaged / written off</option>
          <option value="recount">Stock recount</option>
          <option value="return">Customer return</option>
        </select>
        <p><button type="submit" ${busy ? "disabled" : ""}>${busy ? "Saving…" : "Apply adjustment"}</button></p>
      </form>
      ${message ? `<div class="result ${isError ? "error" : ""}">${esc(message)}</div>` : ""}
    </div>`;
  const form = document.getElementById("f") as HTMLFormElement;
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(form);
    const delta = Number(fd.get("delta"));
    busy = true;
    render();
    try {
      // The form's reason select already holds reason codes (purchase, sale,
      // damaged, recount, return) — send both the code and the free text so
      // the audit trail stays filterable by cause.
      const reasonCode = String(fd.get("reason") ?? "adjustment");
      const res = await app.callServerTool({
        name: "adjust_stock",
        arguments: {
          sku: String(fd.get("sku") ?? "").trim(),
          delta,
          reason: reasonCode,
          reason_code: reasonCode,
        },
      });
      const text = (res as { content?: { text?: string }[] }).content?.[0]?.text ?? "Done.";
      message = text;
      isError = !!(res as { isError?: boolean }).isError;
    } catch (e) {
      message = `Could not adjust stock: ${e instanceof Error ? e.message : String(e)}`;
      isError = true;
    }
    busy = false;
    render();
  });
}

const app = new App({ name: "stockroom-adjust-stock", version: "1.0.0" });
app.ontoolinput = (params) => {
  const args = (params as unknown as { arguments?: { sku?: string } }).arguments;
  if (args?.sku) sku = args.sku;
  render();
};
app.ontoolresult = (params) => {
  // Per the MCP Apps spec the notification params ARE the CallToolResult
  // (see common.ts toolResultStructured) — the old code read
  // `params.result`, which never exists, so the confirmation never showed.
  const sc = toolResultStructured<{ sku?: string; totalStock?: number }>(params);
  if (sc?.sku) {
    message = `Updated ${sc.sku}: now ${sc.totalStock} in stock.`;
    isError = false;
  } else {
    const text = toolResultText(params);
    if (text) {
      message = text;
      isError = false;
    }
  }
  render();
};
// Complete the MCP Apps handshake (ui/initialize). Without connect() the
// host never learns the widget is ready and ChatGPT times the card out —
// Claude tolerates a missing handshake, ChatGPT does not. Handlers are
// registered first so no one-shot notification is missed. connect() also
// enables callServerTool() (the Apply button) without a console warning.
app.connect().catch((e) => console.warn("[stockroom] widget connect failed:", e));
render();
