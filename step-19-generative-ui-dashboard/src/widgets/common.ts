// Shared widget helpers — plain CSS + small DOM utilities.
// Widgets run in a sandboxed iframe inside Claude/ChatGPT; no external
// resources are loaded (single bundled file), the host theme is respected
// via prefers-color-scheme, and untrusted text is always escaped before it
// reaches innerHTML (rendered as text, never as markup).

export const CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.45; color: #1a1a1a; background: #ffffff; }
@media (prefers-color-scheme: dark) { body { color: #ececec; background: #16181d; } }
.wrap { padding: 16px; max-width: 760px; margin: 0 auto; }
h1 { font-size: 18px; margin: 0 0 4px; }
h2 { font-size: 15px; margin: 18px 0 8px; }
ul { margin: 6px 0; padding-left: 20px; }
.sub { color: #666; font-size: 13px; margin: 0 0 12px; }
@media (prefers-color-scheme: dark) { .sub { color: #aaa; } }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; margin: 12px 0; }
.kpi { border: 1px solid #e2e2e2; border-radius: 10px; padding: 10px 12px; background: #fafafa; }
@media (prefers-color-scheme: dark) { .kpi { border-color: #333; background: #1e2127; } }
.kpi .v { font-size: 20px; font-weight: 700; }
.kpi .l { font-size: 12px; color: #666; }
@media (prefers-color-scheme: dark) { .kpi .l { color: #aaa; } }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #eee; }
@media (prefers-color-scheme: dark) { th, td { border-color: #2c2f36; } }
th { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #888; }
.badge { display: inline-block; font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 20px; background: #e7f5ff; color: #1864ab; }
.badge.pending { background: #fff3bf; color: #e67700; }
.badge.delivered { background: #d3f9d8; color: #2b8a3e; }
.badge.cancelled { background: #ffe3e3; color: #c92a2a; }
@media (prefers-color-scheme: dark) { .badge { background: #1864ab33; } .badge.pending { background: #e6770033; } .badge.delivered { background: #2b8a3e33; } .badge.cancelled { background: #c92a2a33; } }
.chart { display: flex; align-items: flex-end; gap: 8px; height: 180px; margin: 16px 0 4px; }
.col { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; height: 100%; min-width: 0; }
.col .bar { width: 100%; max-width: 56px; background: #1971c2; border-radius: 6px 6px 0 0; min-height: 2px; }
.col .val { font-size: 11px; font-weight: 600; margin-bottom: 4px; white-space: nowrap; }
.labels { display: flex; gap: 8px; }
.labels span { flex: 1; text-align: center; font-size: 11px; color: #888; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
input, select, button { font: inherit; padding: 8px 10px; border-radius: 8px; border: 1px solid #ccc; background: inherit; color: inherit; }
button { background: #1971c2; color: #fff; border: none; cursor: pointer; font-weight: 600; }
button:disabled { opacity: .5; cursor: default; }
label { display: block; font-size: 12px; font-weight: 600; margin: 10px 0 4px; }
label + input, label + select { width: 100%; }
.result { margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: #e7f5ff; color: #1864ab; }
.error { background: #ffe3e3; color: #c92a2a; }
@media (prefers-color-scheme: dark) { .result { background: #1864ab33; } .error { background: #c92a2a33; } }
.empty { color: #888; padding: 18px 0; text-align: center; }
:focus-visible { outline: 2px solid #1971c2; outline-offset: 2px; }
`;

export function mountCss(): void {
  if (document.getElementById("stockroom-css")) return;
  const s = document.createElement("style");
  s.id = "stockroom-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}

/** Escape untrusted text before interpolation into innerHTML. */
export function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function money(n: unknown): string {
  const v = typeof n === "number" ? n : Number(n ?? 0);
  return `$${Number.isFinite(v) ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : "0"}`;
}

/**
 * Unwrap a `ui/tool-result` notification into the tool's structuredContent.
 * Per the MCP Apps spec the notification params ARE the CallToolResult, so
 * `params.structuredContent` is the spec shape; the wrapped
 * `params.result.structuredContent` is accepted as a fallback.
 */
export function toolResultStructured<T>(params: unknown): T | undefined {
  const p = params as { structuredContent?: T; result?: { structuredContent?: T } } | null | undefined;
  return p?.structuredContent ?? p?.result?.structuredContent;
}

export function toolResultText(params: unknown): string | undefined {
  const p = params as {
    content?: { type?: string; text?: string }[];
    result?: { content?: { type?: string; text?: string }[] };
  } | null | undefined;
  return p?.content?.[0]?.text ?? p?.result?.content?.[0]?.text;
}

export function statusBadge(status: string): string {
  // Text label always accompanies the colour (never colour alone).
  return `<span class="badge ${esc(status)}">${esc(status)}</span>`;
}
