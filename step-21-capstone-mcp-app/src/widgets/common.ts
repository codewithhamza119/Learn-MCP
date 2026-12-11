// Shared widget helpers — plain CSS + small DOM utilities.
// Widgets run in a sandboxed iframe inside Claude/ChatGPT; no external
// resources are loaded (single bundled file), and host theme is respected
// via prefers-color-scheme.

export const CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.45; color: #1a1a1a; background: #ffffff; }
@media (prefers-color-scheme: dark) { body { color: #ececec; background: #16181d; } }
.wrap { padding: 16px; max-width: 720px; margin: 0 auto; }
h1 { font-size: 18px; margin: 0 0 4px; }
h2 { font-size: 15px; margin: 18px 0 8px; }
.sub { color: #666; font-size: 13px; margin: 0 0 12px; }
@media (prefers-color-scheme: dark) { .sub { color: #aaa; } }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; margin: 12px 0; }
.kpi { border: 1px solid #e2e2e2; border-radius: 10px; padding: 10px 12px; background: #fafafa; }
@media (prefers-color-scheme: dark) { .kpi { border-color: #333; background: #1e2127; } }
.kpi .v { font-size: 20px; font-weight: 700; }
.kpi .l { font-size: 12px; color: #666; }
@media (prefers-color-scheme: dark) { .kpi .l { color: #aaa; } }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #eee; }
@media (prefers-color-scheme: dark) { th, td { border-color: #2c2f36; } }
th { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #888; }
.bar { height: 6px; border-radius: 3px; background: #eee; overflow: hidden; min-width: 60px; }
@media (prefers-color-scheme: dark) { .bar { background: #333; } }
.bar > i { display: block; height: 100%; background: #2f9e44; }
.bar.low > i { background: #e8590c; }
.bar.out > i { background: #e03131; }
.badge { display: inline-block; font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 20px; }
.badge.ok { background: #d3f9d8; color: #2b8a3e; }
.badge.low { background: #ffe8cc; color: #b25e09; }
.badge.out, .badge.over { background: #ffe3e3; color: #c92a2a; }
@media (prefers-color-scheme: dark) { .badge.ok { background: #2b8a3e33; } .badge.low { background: #b25e0933; } .badge.out, .badge.over { background: #c92a2a33; } }
input, select, button { font: inherit; padding: 8px 10px; border-radius: 8px; border: 1px solid #ccc; background: inherit; color: inherit; }
input[type="search"] { width: 100%; margin: 8px 0; }
button { background: #1971c2; color: #fff; border: none; cursor: pointer; font-weight: 600; }
button:disabled { opacity: .5; cursor: default; }
label { display: block; font-size: 12px; font-weight: 600; margin: 10px 0 4px; }
label + input, label + select { width: 100%; }
.result { margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: #e7f5ff; color: #1864ab; }
@media (prefers-color-scheme: dark) { .result { background: #1864ab33; } }
.error { background: #ffe3e3; color: #c92a2a; }
@media (prefers-color-scheme: dark) { .error { background: #c92a2a33; } }
.empty { color: #888; padding: 18px 0; text-align: center; }
.row { display: flex; gap: 8px; align-items: center; }
`;

export function mountCss(): void {
  if (document.getElementById("stockroom-css")) return;
  const s = document.createElement("style");
  s.id = "stockroom-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}

export function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function money(n: unknown): string {
  const v = typeof n === "number" ? n : Number(n ?? 0);
  return `$${Number.isFinite(v) ? v.toFixed(2) : "0.00"}`;
}

/**
 * Unwrap a `ui/tool-result` notification into the tool's structuredContent.
 *
 * ROOT-CAUSE FIX (11 Dec 2026): every widget read
 * `params.result.structuredContent` — but per the MCP Apps spec
 * (`McpUiToolResultNotification.params: CallToolResult`) the notification
 * params ARE the CallToolResult, so `params.result` is always undefined
 * and the widget rendered "No product data yet" forever, in every host.
 * The card opening (handshake) worked; the data path never did.
 * Accept the spec shape first, and the wrapped shape as a fallback in
 * case a host ever nests the result.
 */
export function toolResultStructured<T>(params: unknown): T | undefined {
  const p = params as { structuredContent?: T; result?: { structuredContent?: T } } | null | undefined;
  return p?.structuredContent ?? p?.result?.structuredContent;
}

/** Same unwrap for the human-readable text block of a tool result. */
export function toolResultText(params: unknown): string | undefined {
  const p = params as {
    content?: { type?: string; text?: string }[];
    result?: { content?: { type?: string; text?: string }[] };
  } | null | undefined;
  return p?.content?.[0]?.text ?? p?.result?.content?.[0]?.text;
}

export function stockBadge(p: { totalStock: number; minQuantity: number; isOversold?: boolean; isLow?: boolean }): string {
  if (p.isOversold) return `<span class="badge over">OVERSOLD</span>`;
  if (p.totalStock === 0) return `<span class="badge out">OUT OF STOCK</span>`;
  if (p.isLow || p.totalStock < p.minQuantity) return `<span class="badge low">LOW</span>`;
  return `<span class="badge ok">OK</span>`;
}

export function stockBar(p: { totalStock: number; minQuantity: number }): string {
  const pct = Math.min(100, Math.round((p.totalStock / Math.max(p.minQuantity * 2, 1)) * 100));
  const cls = p.totalStock === 0 ? "bar out" : p.totalStock < p.minQuantity ? "bar low" : "bar";
  return `<div class="${cls}"><i style="width:${pct}%"></i></div>`;
}
