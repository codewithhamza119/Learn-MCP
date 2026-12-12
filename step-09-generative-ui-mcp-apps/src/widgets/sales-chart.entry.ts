// Sales Chart widget — linked to get_sales_summary. The server aggregates
// revenue by month/category; the widget only draws bars, so the payload
// stays chart-sized however many orders exist. A toggle re-calls the tool
// through the host with the other grouping.
import { App } from "@modelcontextprotocol/ext-apps";
import { esc, money, mountCss, toolResultStructured } from "./common.js";

mountCss();
const root = document.getElementById("app")!;

interface Bucket { label: string; revenue: number; orders: number; units: number }
interface Data {
  company?: string; groupBy?: string; series?: Bucket[];
  totalRevenue?: number; orderCount?: number; avgOrderValue?: number;
}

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
  const series = data.series ?? [];
  const max = Math.max(0, ...series.map((b) => b.revenue));
  root.innerHTML = `
    <div class="wrap">
      <h1>📈 Sales</h1>
      <p class="sub">${esc(data.company ?? "Stockroom")} · revenue by ${esc(data.groupBy ?? "month")}</p>
      ${gotData ? `
      <div class="kpis">
        <div class="kpi"><div class="v">${money(data.totalRevenue)}</div><div class="l">Total revenue</div></div>
        <div class="kpi"><div class="v">${esc(data.orderCount ?? 0)}</div><div class="l">Orders</div></div>
        <div class="kpi"><div class="v">${money(data.avgOrderValue)}</div><div class="l">Average order</div></div>
      </div>` : ""}
      <label for="group">Group by</label>
      <select id="group" ${busy ? "disabled" : ""}>
        <option value="month"${data.groupBy !== "category" ? " selected" : ""}>month</option>
        <option value="category"${data.groupBy === "category" ? " selected" : ""}>category</option>
      </select>
      ${series.length ? `
      <div class="chart" role="img" aria-label="Bar chart of revenue by ${esc(data.groupBy ?? "month")}">
        ${series.map((b) => `
          <div class="col" title="${esc(b.label)}: ${money(b.revenue)} (${b.orders} orders)">
            <div class="val">${money(b.revenue)}</div>
            <div class="bar" style="height:${max ? Math.max(2, Math.round((b.revenue / max) * 130)) : 2}px"></div>
          </div>`).join("")}
      </div>
      <div class="labels">${series.map((b) => `<span>${esc(b.label)}</span>`).join("")}</div>
      <table>
        <thead><tr><th>${esc(data.groupBy ?? "month")}</th><th>Revenue</th><th>Orders</th><th>Units</th></tr></thead>
        <tbody>${series.map((b) => `<tr><td>${esc(b.label)}</td><td>${money(b.revenue)}</td><td>${b.orders}</td><td>${b.units}</td></tr>`).join("")}</tbody>
      </table>` : `<p class="empty">${gotData ? "No sales data yet." : "Loading sales…"}</p>`}
    </div>`;
  document.getElementById("group")?.addEventListener("change", async (e) => {
    const group_by = (e.target as HTMLSelectElement).value;
    busy = true;
    render();
    try {
      applyResult(await app.callServerTool({ name: "get_sales_summary", arguments: { group_by } }));
    } catch (err) {
      console.warn("[stockroom] get_sales_summary refetch failed:", err);
    } finally {
      busy = false;
      render();
    }
  });
}

const app = new App({ name: "stockroom-sales-chart", version: "1.0.0" });
app.ontoolresult = (params) => applyResult(params);
app.ontoolinput = () => render();
app.connect()
  .then(() => {
    setTimeout(async () => {
      if (gotData) return;
      try {
        applyResult(await app.callServerTool({ name: "get_sales_summary", arguments: {} }));
      } catch (e) {
        console.warn("[stockroom] sales self-fetch failed:", e);
      }
    }, 1000);
  })
  .catch((e) => console.warn("[stockroom] widget connect failed:", e));
render();
