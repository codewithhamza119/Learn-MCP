// Intent-Driven Sales Dashboard widget — linked to sales_dashboard,
// get_sales_forecast and top_customers. It renders ONLY the approved
// section types the server composed (kpis / chart / table / report); an
// unknown section type is ignored, never rendered as raw HTML. Intent
// buttons re-call sales_dashboard through the host, so the same widget
// recomposes itself for a different question without leaving the chat.
import { App } from "@modelcontextprotocol/ext-apps";
import { esc, money, mountCss, statusBadge, toolResultStructured } from "./common.js";

mountCss();
const root = document.getElementById("app")!;

type Section =
  | { type: "kpis"; title: string; items: { label: string; value: string }[] }
  | { type: "chart"; title: string; series: { label: string; value: number; note?: string }[] }
  | { type: "table"; title: string; columns: string[]; rows: string[][] }
  | { type: "report"; title: string; lines: string[] };

interface Dashboard { intent: string; title: string; company: string; sections: Section[] }
interface Data { dashboard?: Dashboard }

const INTENTS: [string, string][] = [
  ["overview", "Overview"],
  ["last_quarter", "Last quarter"],
  ["forecast", "Forecast"],
  ["top_customers", "Top customers"],
  ["top_products", "Top products"],
  ["category_mix", "Category mix"],
  ["pending_orders", "Pending orders"],
];

let dashboard: Dashboard | undefined;
let busy = false;

function applyResult(params: unknown): void {
  const sc = toolResultStructured<Data>(params);
  if (sc?.dashboard) {
    dashboard = sc.dashboard;
    render();
  }
}

function sectionHtml(s: Section): string {
  switch (s.type) {
    case "kpis":
      return `<div class="kpis">${s.items
        .map((i) => `<div class="kpi"><div class="v">${esc(i.value)}</div><div class="l">${esc(i.label)}</div></div>`)
        .join("")}</div>`;
    case "chart": {
      const max = Math.max(0, ...s.series.map((b) => b.value));
      return `
        <h2>${esc(s.title)}</h2>
        <div class="chart" role="img" aria-label="Bar chart: ${esc(s.title)}">
          ${s.series.map((b) => `
            <div class="col" title="${esc(b.label)}: ${money(b.value)}${b.note ? ` (${esc(b.note)})` : ""}">
              <div class="val">${money(b.value)}</div>
              <div class="bar" style="height:${max ? Math.max(2, Math.round((b.value / max) * 130)) : 2}px;${b.note === "forecast" ? "opacity:.45" : ""}"></div>
            </div>`).join("")}
        </div>
        <div class="labels">${s.series.map((b) => `<span>${esc(b.label)}${b.note === "forecast" ? " (est.)" : ""}</span>`).join("")}</div>`;
    }
    case "table":
      return `
        <h2>${esc(s.title)}</h2>
        <table>
          <thead><tr>${s.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
          <tbody>${s.rows
            .map(
              (r) =>
                `<tr>${r
                  .map((cell) =>
                    ["pending", "confirmed", "shipped", "delivered", "cancelled"].includes(cell)
                      ? `<td>${statusBadge(cell)}</td>`
                      : `<td>${esc(cell)}</td>`,
                  )
                  .join("")}</tr>`,
            )
            .join("")}</tbody>
        </table>`;
    case "report":
      return `<h2>${esc(s.title)}</h2><ul>${s.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`;
    default:
      // Approved-parts governance on the client too: unknown sections are
      // dropped, never interpreted.
      return "";
  }
}

function render(): void {
  root.innerHTML = `
    <div class="wrap">
      <h1>📊 ${esc(dashboard?.title ?? "Sales Dashboard")}</h1>
      <p class="sub">${esc(dashboard?.company ?? "Stockroom")}${dashboard ? ` · intent: ${esc(dashboard.intent)}` : ""}</p>
      <div role="group" aria-label="Dashboard intent" style="display:flex;flex-wrap:wrap;gap:6px;margin:8px 0">
        ${INTENTS.map(
          ([intent, label]) =>
            `<button type="button" data-intent="${intent}" ${busy ? "disabled" : ""} style="${dashboard?.intent === intent ? "" : "background:transparent;color:inherit;border:1px solid #888"}">${label}</button>`,
        ).join("")}
      </div>
      ${dashboard ? dashboard.sections.map(sectionHtml).join("") : `<p class="empty">Loading dashboard…</p>`}
    </div>`;
  root.querySelectorAll("[data-intent]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const intent = (btn as HTMLElement).dataset.intent;
      if (!intent || intent === dashboard?.intent) return;
      busy = true;
      render();
      try {
        applyResult(await app.callServerTool({ name: "sales_dashboard", arguments: { intent } }));
      } catch (e) {
        console.warn("[stockroom] dashboard recompose failed:", e);
      } finally {
        busy = false;
        render();
      }
    });
  });
}

const app = new App({ name: "stockroom-sales-dashboard", version: "1.0.0" });
app.ontoolresult = (params) => applyResult(params);
app.ontoolinput = () => render();
app.connect()
  .then(() => {
    setTimeout(async () => {
      if (dashboard) return;
      try {
        applyResult(
          await app.callServerTool({ name: "sales_dashboard", arguments: { intent: "overview" } }),
        );
      } catch (e) {
        console.warn("[stockroom] dashboard self-fetch failed:", e);
      }
    }, 1000);
  })
  .catch((e) => console.warn("[stockroom] widget connect failed:", e));
render();
